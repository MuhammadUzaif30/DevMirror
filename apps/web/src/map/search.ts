import { nameOf } from "./model";

export interface Found {
  id: string;
  path: string;
}

/** The best first: names that start like the text, then names, then paths with it. */
export function search(files: readonly Found[], text: string): Found[] {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const [first = ""] = words;

  return files
    .flatMap((file) => {
      const path = file.path.toLowerCase();
      if (!words.every((word) => path.includes(word))) return [];
      const name = nameOf(path);
      const rank =
        name === text.trim().toLowerCase()
          ? 0
          : name.startsWith(first)
            ? 1
            : name.includes(first)
              ? 2
              : 3;
      return [{ file, rank }];
    })
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        a.file.path.length - b.file.path.length ||
        (a.file.path < b.file.path ? -1 : 1),
    )
    .map(({ file }) => file);
}
