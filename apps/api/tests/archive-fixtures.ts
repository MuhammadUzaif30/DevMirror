// Builds tar archives at run time, byte by byte, including ones no real tool
// would write. No malicious archive is stored in the repository.
import { gzipSync } from "node:zlib";
import { withoutSymbols } from "../src/scanner/answer.js";
import { SCAN_LIMITS, type ScanLimits } from "../src/scanner/limits.js";
import type { FileParser } from "../src/scanner/parsing.js";
import { type ScanSummary, type ScannedFile, scanArchive } from "../src/scanner/scan.js";
import type { ParseSummary } from "../src/scanner/symbols.js";

export const SHA = "0123456789abcdef0123456789abcdef01234567";
export const ROOT = "owner-repo-0123456";

export interface HeaderOptions {
  name: string | Buffer;
  type?: string;
  size?: number;
  linkName?: string;
  prefix?: string;
  /** Changes the finished 512-byte header; the checksum is computed afterwards. */
  patch?: (header: Buffer) => void;
  /** Overrides the checksum field. */
  checksum?: string;
}

const octal = (value: number, width: number) => value.toString(8).padStart(width - 1, "0") + "\0";

export function header(options: HeaderOptions): Buffer {
  const { name, type = "0", size = 0, linkName = "", prefix = "", patch, checksum } = options;
  const block = Buffer.alloc(512);
  (typeof name === "string" ? Buffer.from(name) : name).copy(block, 0, 0, 100);
  block.write("0000664\0", 100, "latin1");
  block.write("0000000\0", 108, "latin1");
  block.write("0000000\0", 116, "latin1");
  block.write(octal(size, 12), 124, "latin1");
  block.write(octal(0, 12), 136, "latin1");
  block.write(type, 156, "latin1");
  block.write(linkName, 157, 100, "utf8");
  block.write("ustar\0" + "00", 257, "latin1");
  block.write("root\0", 265, "latin1");
  block.write("root\0", 297, "latin1");
  block.write(prefix, 345, 155, "utf8");
  patch?.(block);
  block.fill(0x20, 148, 156);
  const sum = block.reduce((total, byte) => total + byte, 0);
  block.write(checksum ?? octal(sum, 8), 148, "latin1");
  return block;
}

export function padded(contents: Buffer): Buffer {
  return Buffer.concat([contents, Buffer.alloc((512 - (contents.length % 512)) % 512)]);
}

export function record(key: string, value: string | Buffer): Buffer {
  const tail = Buffer.concat([Buffer.from(` ${key}=`), Buffer.from(value), Buffer.from("\n")]);
  let length = tail.length + 1;
  while (String(length).length + tail.length !== length) length += 1;
  return Buffer.concat([Buffer.from(String(length)), tail]);
}

export function extended(type: "g" | "x", ...records: Buffer[]): Buffer {
  const body = Buffer.concat(records);
  return Buffer.concat([
    header({ name: "pax_global_header", type, size: body.length }),
    padded(body),
  ]);
}

export const END = Buffer.alloc(1024);
export const commit = (sha = SHA) => extended("g", record("comment", sha));
export const directory = (name: string) => header({ name: `${ROOT}/${name}`, type: "5" });
export const root = () => directory("");

export function file(path: string | Buffer, contents: string | Buffer = "x\n"): Buffer {
  const bytes = Buffer.from(contents);
  const name = Buffer.concat([Buffer.from(`${ROOT}/`), Buffer.from(path)]);
  const head =
    name.length <= 100
      ? header({ name, size: bytes.length })
      : Buffer.concat([
          extended("x", record("path", name)),
          header({ name: "long.data", size: bytes.length }),
        ]);
  return Buffer.concat([head, padded(bytes)]);
}

/** A complete archive with the usual commit header, top folder and end marker. */
export const archive = (...parts: Buffer[]) => Buffer.concat([commit(), root(), ...parts, END]);

export async function* chunks(bytes: Uint8Array, size = 65_536): AsyncGenerator<Uint8Array> {
  for (let start = 0; start < bytes.length; start += size) {
    yield bytes.subarray(start, start + size);
  }
}

/** Stands in for the parser process where a test is about the archive. */
export const noParser: Pick<FileParser, "parse"> = {
  parse: async () => withoutSymbols("parsed"),
};

/** Compresses and scans; `raw` passes the bytes through unchanged. */
export async function scan(
  tar: Buffer,
  {
    limits = {},
    raw = false,
    chunkSize,
    sha = SHA,
    parser = noParser,
  }: {
    limits?: Partial<ScanLimits>;
    raw?: boolean;
    chunkSize?: number;
    sha?: string;
    parser?: Pick<FileParser, "parse">;
  } = {},
): Promise<{ files: ScannedFile[]; summary: ScanSummary; parse: ParseSummary }> {
  const files: ScannedFile[] = [];
  const result = await scanArchive(
    chunks(raw ? tar : gzipSync(tar), chunkSize),
    { commitSha: sha, limits: { ...SCAN_LIMITS, ...limits } },
    parser,
    (entry) => void files.push(entry),
  );
  return { files, ...result };
}
