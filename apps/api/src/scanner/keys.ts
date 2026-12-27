import { createHash } from "node:crypto";

/**
 * Ids that stay the same in the next analysis as long as the code keeps its
 * names and addresses. Lines are not part of them.
 */
const short = (letter: string, parts: readonly string[]) =>
  `${letter}${createHash("sha256").update(parts.join("\0")).digest("hex").slice(0, 12)}`;

export const appKey = (kind: string, folder: string) => short("a", [kind, folder]);
export const pageKey = (app: string, path: string, name: string) => short("p", [app, path, name]);
export const sharedKey = (app: string, path: string, name: string) => short("s", [app, path, name]);
/** `nth` tells apart what is registered more than once. */
export const routeKey = (app: string, method: string, path: string, nth = 0) =>
  short("r", nth === 0 ? [app, method, path] : [app, method, path, String(nth)]);
export const modelKey = (path: string, name: string) => short("m", [path, name]);
export const flowKey = (
  path: string,
  name: string,
  method: string,
  addresses: readonly string[],
  nth = 0,
) =>
  short("f", [
    path,
    name,
    method,
    ...addresses.filter((address) => address !== "").sort(),
    ...(nth === 0 ? [] : [String(nth)]),
  ]);
