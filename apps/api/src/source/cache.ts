export const SOURCE_CACHE_BYTES = 20_000_000;
export const SOURCE_CACHE_TTL_MS = 15 * 60_000;

/** Which file: DevMirror's ID of the repository, which belongs to one user. */
export interface SourceKey {
  repositoryId: string;
  commitSha: string;
  path: string;
}

/**
 * Files that were fetched a moment ago, in this process's memory only. Whether the
 * user may see one, and whether the repository is still public, is asked before
 * every read: the cache knows nothing about that. The files not used for the
 * longest time make room for new ones.
 */
export function createSourceCache({
  maxBytes = SOURCE_CACHE_BYTES,
  ttlMs = SOURCE_CACHE_TTL_MS,
  now = Date.now,
}: { maxBytes?: number; ttlMs?: number; now?: () => number } = {}) {
  type Entry = {
    repositoryId: string;
    bytes: Buffer;
    size: number;
    expiresAt: number;
    timer: ReturnType<typeof setTimeout>;
  };
  // In the order of their last use.
  const entries = new Map<string, Entry>();
  let total = 0;

  const idOf = ({ repositoryId, commitSha, path }: SourceKey) =>
    JSON.stringify([repositoryId, commitSha, path]);

  function remove(id: string): void {
    const entry = entries.get(id);

    if (entry) {
      clearTimeout(entry.timer);
      entries.delete(id);
      total -= entry.size;
    }
  }

  return {
    get(key: SourceKey): Buffer | undefined {
      const id = idOf(key);
      const entry = entries.get(id);

      if (!entry) {
        return undefined;
      }

      if (entry.expiresAt <= now()) {
        remove(id);
        return undefined;
      }

      entries.delete(id);
      entries.set(id, entry);
      return entry.bytes;
    },

    set(key: SourceKey, bytes: Buffer): void {
      const id = idOf(key);
      const size = bytes.length + id.length;
      remove(id);

      if (size > maxBytes) {
        return;
      }

      for (const oldest of entries.keys()) {
        if (total + size <= maxBytes) break;
        remove(oldest);
      }

      // Leaves the memory in time, also if nobody asks for it again.
      const timer = setTimeout(() => remove(id), ttlMs);
      timer.unref();
      entries.set(id, {
        repositoryId: key.repositoryId,
        bytes,
        size,
        expiresAt: now() + ttlMs,
        timer,
      });
      total += size;
    },

    /** Everything of one repository: it was deleted, or is no longer public. */
    forget(repositoryId: string): void {
      for (const [id, entry] of entries) {
        if (entry.repositoryId === repositoryId) remove(id);
      }
    },

    /** Bytes in use. */
    size: () => total,
  };
}

export type SourceCache = ReturnType<typeof createSourceCache>;
