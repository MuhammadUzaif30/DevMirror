/** A process that needs more than this part of its memory will soon end without a word. */
const FULL = 0.85;
/** What is no longer needed is taken away within this time. */
const WINDOW_MS = 1_000;

/**
 * Says when `limitMb` is nearly used up, so that this process can still write down what it has
 * found. What counts is the least that was in use for a while: the rest is only waiting to be
 * taken away.
 */
export function memoryWatch(
  limitMb: number,
  used = () => process.memoryUsage().heapUsed,
  now = () => performance.now(),
): () => boolean {
  const limit = FULL * limitMb * 1024 * 1024;
  let start = now();
  let least = Infinity;
  let isFull = false;

  return () => {
    if (isFull) return true;
    least = Math.min(least, used());
    if (now() - start < WINDOW_MS) return false;
    isFull = least > limit;
    start = now();
    least = Infinity;
    return isFull;
  };
}
