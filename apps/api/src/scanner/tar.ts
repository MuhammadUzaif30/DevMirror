import { ScanError } from "./errors.js";

/**
 * A read-only reader for the tar subset that `git archive` writes (GitHub's
 * tarballs): ustar headers for files, folders and symbolic links, one global
 * extended header with the commit ID, and extended headers with path,
 * linkpath and size. Everything else is refused. It never writes anything and
 * never interprets a path; paths.ts judges them after the extended headers
 * have been applied.
 */

const BLOCK = 512;
/** The largest extended header accepted (Git's own paths stay far below). */
export const MAX_EXTENDED_HEADER_BYTES = 65_536;

export type TarEntryType = "file" | "directory" | "symlink";

export interface TarEntry {
  type: TarEntryType;
  /** The final path, extended headers applied: raw bytes, not checked yet. */
  path: Buffer;
  size: number;
}

export interface TarHandler {
  /** Called once per entry; returns a sink for the contents, or undefined to skip them. */
  entry(entry: TarEntry): TarSink | undefined;
  /** The commit ID of the archive's global header. */
  commit(id: string): void;
}

export interface TarSink {
  data(chunk: Buffer): void;
  end(): void;
}

function invalid(detail: string): ScanError {
  return new ScanError("ARCHIVE_INVALID", detail);
}

function isZero(bytes: Buffer): boolean {
  return bytes.every((byte) => byte === 0);
}

/** A NUL-terminated field; bytes hidden after the terminator are refused. */
function textField(header: Buffer, start: number, length: number): Buffer {
  const field = header.subarray(start, start + length);
  const end = field.indexOf(0);

  if (end === -1) {
    return field;
  }

  if (!isZero(field.subarray(end))) {
    throw invalid("header text field");
  }

  return field.subarray(0, end);
}

/** An octal field: digits, then only NUL or space. No base-256, sign or blank. */
function octalField(header: Buffer, start: number, length: number): number {
  const match = /^([0-7]+)[\0 ]*$/.exec(header.toString("latin1", start, start + length));

  if (!match) {
    throw invalid("header number field");
  }

  return Number.parseInt(match[1] as string, 8);
}

function assertChecksum(header: Buffer): void {
  let sum = 0;

  for (let index = 0; index < BLOCK; index += 1) {
    sum += index >= 148 && index < 156 ? 0x20 : (header[index] as number);
  }

  if (octalField(header, 148, 8) !== sum) {
    throw invalid("header checksum");
  }
}

/** The records of an extended header: "<length> <key>=<value>\n", each key once. */
function parseRecords(body: Buffer, allowed: readonly string[]): Map<string, Buffer> {
  const records = new Map<string, Buffer>();
  let offset = 0;

  while (offset < body.length) {
    const space = body.indexOf(0x20, offset);
    const digits = space === -1 ? "" : body.toString("latin1", offset, Math.min(space, offset + 8));

    if (!/^[1-9][0-9]{0,6}$/.test(digits)) {
      throw invalid("extended header length");
    }

    const end = offset + Number(digits);

    if (end > body.length || end <= space + 1 || body[end - 1] !== 0x0a) {
      throw invalid("extended header record");
    }

    const equals = body.indexOf(0x3d, space + 1);

    if (equals === -1 || equals >= end) {
      throw invalid("extended header record");
    }

    const key = body.toString("latin1", space + 1, equals);
    const value = body.subarray(equals + 1, end - 1);

    // Sparse-file, ownership, time and vendor keys are not needed: refused.
    if (!allowed.includes(key)) {
      throw invalid("extended header key");
    }

    if (records.has(key) || value.length === 0 || value.includes(0)) {
      throw invalid("extended header value");
    }

    records.set(key, value);
    offset = end;
  }

  if (records.size === 0) {
    throw invalid("empty extended header");
  }

  return records;
}

type State =
  | { kind: "header" }
  | { kind: "extended"; type: "g" | "x"; size: number; chunks: Buffer[]; remaining: number }
  | { kind: "body"; size: number; sink: TarSink | undefined; remaining: number }
  | { kind: "padding"; remaining: number }
  | { kind: "trailer" };

export class TarReader {
  readonly #handler: TarHandler;
  readonly #block = Buffer.alloc(BLOCK);
  #filled = 0;
  #state: State = { kind: "header" };
  #headers = 0;
  #zeroBlocks = 0;
  #extended: Map<string, Buffer> | undefined;

  constructor(handler: TarHandler) {
    this.#handler = handler;
  }

  write(input: Buffer): void {
    let chunk = input;

    while (chunk.length > 0) {
      const state = this.#state;

      switch (state.kind) {
        case "header": {
          const taken = Math.min(BLOCK - this.#filled, chunk.length);
          chunk.copy(this.#block, this.#filled, 0, taken);
          this.#filled += taken;
          chunk = chunk.subarray(taken);

          if (this.#filled === BLOCK) {
            this.#filled = 0;
            this.#header(this.#block);
          }

          break;
        }
        case "extended": {
          const part = chunk.subarray(0, state.remaining);
          state.chunks.push(Buffer.from(part));
          state.remaining -= part.length;
          chunk = chunk.subarray(part.length);

          if (state.remaining === 0) {
            this.#extendedHeader(state.type, Buffer.concat(state.chunks));
            this.#pad(state.size);
          }

          break;
        }
        case "body": {
          const part = chunk.subarray(0, state.remaining);
          state.sink?.data(part);
          state.remaining -= part.length;
          chunk = chunk.subarray(part.length);

          if (state.remaining === 0) {
            state.sink?.end();
            this.#pad(state.size);
          }

          break;
        }
        case "padding": {
          const part = chunk.subarray(0, state.remaining);

          if (!isZero(part)) {
            throw invalid("non-zero padding");
          }

          state.remaining -= part.length;
          chunk = chunk.subarray(part.length);

          if (state.remaining === 0) {
            this.#state = { kind: "header" };
          }

          break;
        }
        case "trailer":
          if (!isZero(chunk)) {
            throw invalid("data after the end marker");
          }

          return;
      }
    }
  }

  /** Call at the end of the input: a complete archive ended with its marker. */
  end(): void {
    if (this.#state.kind !== "trailer") {
      throw invalid("truncated archive");
    }
  }

  #pad(size: number): void {
    const remaining = (BLOCK - (size % BLOCK)) % BLOCK;
    this.#state = remaining === 0 ? { kind: "header" } : { kind: "padding", remaining };
  }

  #header(header: Buffer): void {
    if (isZero(header)) {
      if (this.#extended) {
        throw invalid("extended header without an entry");
      }

      this.#zeroBlocks += 1;

      if (this.#zeroBlocks === 2) {
        this.#state = { kind: "trailer" };
      }

      return;
    }

    if (this.#zeroBlocks > 0) {
      throw invalid("a single zero block");
    }

    // "ustar", NUL, version "00": the only format git archive writes.
    if (header.toString("latin1", 257, 265) !== "ustar\u000000") {
      throw invalid("not a ustar header");
    }

    assertChecksum(header);

    const first = this.#headers === 0;
    this.#headers += 1;
    const type = String.fromCharCode(header[156] as number);
    const headerSize = octalField(header, 124, 12);

    if (type === "g" || type === "x") {
      // One global header, at the very start; never two extended headers in a row.
      if (this.#extended || (type === "g" && !first)) {
        throw invalid("misplaced extended header");
      }

      if (headerSize === 0 || headerSize > MAX_EXTENDED_HEADER_BYTES) {
        throw invalid("extended header size");
      }

      this.#state = { kind: "extended", type, size: headerSize, chunks: [], remaining: headerSize };
      return;
    }

    const extended = this.#extended;
    this.#extended = undefined;
    const entryType: TarEntryType | undefined =
      type === "0" ? "file" : type === "5" ? "directory" : type === "2" ? "symlink" : undefined;

    // Hard links, devices, FIFOs, sparse files and everything unknown.
    if (entryType === undefined) {
      throw new ScanError("ARCHIVE_UNSUPPORTED_ENTRY", "entry type");
    }

    const linkName = textField(header, 157, 100);

    if (entryType !== "symlink" && (linkName.length > 0 || extended?.has("linkpath"))) {
      throw invalid("link target on an entry that is not a link");
    }

    const size = this.#entrySize(headerSize, extended?.get("size"));

    if (entryType !== "file" && size !== 0) {
      throw invalid("contents on an entry that is not a file");
    }

    const name = textField(header, 0, 100);
    const prefix = textField(header, 345, 155);
    const path =
      extended?.get("path") ??
      (prefix.length === 0 ? name : Buffer.concat([prefix, Buffer.from("/"), name]));
    const sink = this.#handler.entry({ type: entryType, path: Buffer.from(path), size });

    if (size === 0) {
      sink?.end();
      this.#state = { kind: "header" };
      return;
    }

    this.#state = { kind: "body", size, sink, remaining: size };
  }

  #entrySize(headerSize: number, record: Buffer | undefined): number {
    if (record === undefined) {
      return headerSize;
    }

    const text = record.toString("latin1");

    // Git writes this record only when the size does not fit the header, whose
    // own field is then 0. Two different sizes would let two readers disagree.
    if (!/^(0|[1-9][0-9]{0,14})$/.test(text) || (headerSize !== 0 && headerSize !== Number(text))) {
      throw invalid("conflicting sizes");
    }

    return Number(text);
  }

  #extendedHeader(type: "g" | "x", body: Buffer): void {
    if (type === "x") {
      this.#extended = parseRecords(body, ["path", "linkpath", "size"]);
      return;
    }

    const comment = parseRecords(body, ["comment"]).get("comment")?.toString("latin1") ?? "";

    if (!/^[0-9a-f]{40}$/.test(comment)) {
      throw invalid("commit ID");
    }

    this.#handler.commit(comment);
  }
}
