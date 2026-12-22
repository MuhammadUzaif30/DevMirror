import { createGunzip } from "node:zlib";
import { detectLanguage, inspectContents } from "./classify.js";
import { ScanError } from "./errors.js";
import type { ScanLimits } from "./limits.js";
import { PathChecker, SKIP_REASONS, type SkipReason } from "./paths.js";
import { type TarEntry, TarReader, type TarSink } from "./tar.js";

/** One kept file: facts about it, never its contents. */
export interface ScannedFile {
  path: string;
  language: string | null;
  sha256: string;
  size: number;
  lines: number;
  generated: boolean;
}

export interface ScanSummary {
  entries: number;
  directories: number;
  files: number;
  /** Kept files whose path differs from another one only by letter case. */
  caseCollisions: number;
  extractedBytes: number;
  /** False when the archive carried no commit ID to compare. */
  commitVerified: boolean;
  skipped: Record<SkipReason, number>;
}

export interface ScanRequest {
  commitSha: string;
  limits: ScanLimits;
}

/**
 * Scans one gzip-compressed tar archive from a stream, in memory: at most one
 * file (maxFileBytes) is held at a time and nothing is written anywhere.
 * Kept files go to `emit` in archive order; the summary comes last. Throws
 * ScanError for a refused archive.
 */
export async function scanArchive(
  source: AsyncIterable<Uint8Array>,
  { commitSha, limits }: ScanRequest,
  emit: (file: ScannedFile) => Promise<void> | void,
): Promise<ScanSummary> {
  const summary: ScanSummary = {
    entries: 0,
    directories: 0,
    files: 0,
    caseCollisions: 0,
    extractedBytes: 0,
    commitVerified: false,
    skipped: Object.fromEntries(SKIP_REASONS.map((reason) => [reason, 0])) as Record<
      SkipReason,
      number
    >,
  };
  const paths = new PathChecker(limits);
  const foldedPaths = new Set<string>();
  const ready: ScannedFile[] = [];

  function keep(path: string, contents: Buffer): void {
    const facts = inspectContents(path, contents);

    if (typeof facts === "string") {
      summary.skipped[facts] += 1;
      return;
    }

    summary.files += 1;

    if (summary.files > limits.maxFiles) {
      throw new ScanError("TOO_MANY_FILES");
    }

    const folded = path.toLowerCase();

    if (foldedPaths.has(folded)) {
      summary.caseCollisions += 1;
    }

    foldedPaths.add(folded);
    ready.push({ path, language: detectLanguage(path), size: contents.length, ...facts });
  }

  function entry({ type, path, size }: TarEntry): TarSink | undefined {
    summary.entries += 1;

    if (summary.entries > limits.maxEntries) {
      throw new ScanError("TOO_MANY_ENTRIES");
    }

    const verdict = paths.check(type, path);

    if (verdict.kind === "root") {
      return undefined;
    }

    if (verdict.kind === "directory") {
      summary.directories += 1;
      return undefined;
    }

    if (verdict.kind !== "keep") {
      summary.skipped[verdict.kind] += 1;
      return undefined;
    }

    if (size > limits.maxFileBytes) {
      summary.skipped.file_too_large += 1;
      return undefined;
    }

    // The claimed size is within the limit, so this allocation is bounded.
    const contents = Buffer.alloc(size);
    let filled = 0;

    return {
      data(chunk) {
        chunk.copy(contents, filled);
        filled += chunk.length;
      },
      end: () => keep(verdict.path, contents),
    };
  }

  const reader = new TarReader({
    entry,
    commit(id) {
      if (id !== commitSha) {
        throw new ScanError("COMMIT_MISMATCH");
      }

      summary.commitVerified = true;
    },
  });
  const gunzip = createGunzip({ chunkSize: 65_536 });
  let compressedBytes = 0;
  let feedError: unknown;

  // Feeds the compressed bytes and waits whenever the decompressor is full.
  const feeding = (async () => {
    try {
      for await (const chunk of source) {
        compressedBytes += chunk.byteLength;

        if (compressedBytes > limits.maxArchiveBytes) {
          throw new ScanError("ARCHIVE_TOO_LARGE");
        }

        if (!gunzip.write(chunk) && !gunzip.destroyed) {
          await new Promise<void>((resolve) => {
            const done = () => {
              gunzip.off("drain", done);
              gunzip.off("close", done);
              resolve();
            };
            gunzip.once("drain", done);
            gunzip.once("close", done);
          });
        }

        if (gunzip.destroyed) {
          return;
        }
      }

      gunzip.end();
    } catch (error) {
      feedError = error;
      gunzip.destroy(error instanceof Error ? error : new Error("feed failed"));
    }
  })();

  try {
    for await (const chunk of gunzip as AsyncIterable<Buffer>) {
      summary.extractedBytes += chunk.length;

      if (summary.extractedBytes > limits.maxExtractedBytes) {
        throw new ScanError("EXTRACTED_TOO_LARGE");
      }

      reader.write(chunk);

      for (const file of ready.splice(0)) {
        await emit(file);
      }
    }

    reader.end();
    paths.end();

    // Bytes after the gzip data, which the decompressor silently ignores.
    if (gunzip.bytesWritten !== compressedBytes) {
      throw new ScanError("ARCHIVE_INVALID", "data after the compressed stream");
    }
  } catch (error) {
    gunzip.destroy();

    if (feedError !== undefined) {
      throw feedError;
    }

    if (error instanceof ScanError) {
      throw error;
    }

    // Every other failure here is the decompressor refusing the bytes.
    throw new ScanError("ARCHIVE_INVALID", "compressed data");
  }

  await feeding;

  return summary;
}
