/**
 * Finds the action that somebody describes in their own words. `findActions` is the only door:
 * later an AI answers behind it. That is why it takes its time and gives back keys only. A key
 * that is not in the list is dropped, so nobody can make up an action here.
 */

export interface Searchable {
  key: string;
  /** What else it is called, for example in the code. */
  names?: readonly string[];
  texts: readonly { text: string; weight: number }[];
}

export interface Found {
  /** The best one first. */
  keys: string[];
  /** Nothing fits: what comes nearest, three at most. */
  closest: string[];
}

/** They say nothing about what is looked for. */
const SMALL = new Set(
  (
    "a an and are as at be by can could do does for from happen happens how i if in into is it " +
    "its like me my of on or please see show so somebody someone something that the their them " +
    "then there they this to user users want wants was watch what when where which who will with " +
    "would you your"
  ).split(" "),
);

const wordsOf = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "");

/** "cancelled", "cancels" and "cancelling" all begin with "cancel". */
function stem(word: string): string {
  if (word.length < 5) return word;
  const short = word.replace(/(ings?|ed|es|s|e)$/, "").replace(/([bcdfghjklmnpqrstvwxz])\1$/, "$1");
  return short.length < 3 ? word : short;
}

const pairsOf = (word: string) =>
  Array.from({ length: Math.max(0, word.length - 1) }, (_, at) => word.slice(at, at + 2));

/** From 0 to 1: how many pairs of letters both have. A typing mistake costs only some of them. */
function likeness(one: string, two: string): number {
  if (one.startsWith(two) || two.startsWith(one))
    return Math.min(one.length, two.length) > 2 ? 1 : 0;
  const left = pairsOf(two);
  const total = left.length + pairsOf(one).length;
  let shared = 0;
  for (const pair of pairsOf(one)) {
    const at = left.indexOf(pair);
    if (at === -1) continue;
    left.splice(at, 1);
    shared += 1;
  }
  return total === 0 ? 0 : (2 * shared) / total;
}

/** People describe in sentences: not every word of them has to be there, but most. */
const MOST = 0.6;
/** What a word of another name is worth. */
const NAMED = 4;
/** Less than this of the best one, and it was only met in passing. */
const ENOUGH = 0.3;

function match(query: string, list: readonly Searchable[]): Found {
  const all = wordsOf(query);
  const asked = all.filter((word) => !SMALL.has(word));
  if (asked.length === 0) return { keys: list.map(({ key }) => key), closest: [] };

  const rated = list.map(({ key, names = [], texts }) => {
    const fields = texts.map(({ text, weight }) => ({ weight, words: wordsOf(text) }));
    const best = asked.map((word) =>
      Math.max(
        0,
        ...fields.map(({ weight, words }) =>
          words.some((one) => one.startsWith(stem(word))) ? weight : 0,
        ),
      ),
    );
    const near = asked.reduce(
      (sum, word) =>
        sum +
        Math.max(
          0,
          ...fields.flatMap(({ weight, words }) =>
            words
              .filter((one) => !SMALL.has(one))
              .map((one) => likeness(one, stem(word)) ** 2 * Math.sqrt(weight)),
          ),
        ),
      0,
    );
    const share = best.filter((one) => one > 0).length / asked.length;
    // Another name counts only as a whole: one word of it, and one of something else, is chance.
    const isNamed = names.some((name) => {
      const words = wordsOf(name);
      return asked.every((word) => words.some((one) => one.startsWith(stem(word))));
    });
    const score = share < MOST ? 0 : share * best.reduce((sum, one) => sum + one, 0);
    return { key, near, score: isNamed ? Math.max(score, asked.length * NAMED) : score };
  });
  const top = Math.max(...rated.map(({ score }) => score));
  if (top > 0) {
    const found = rated.filter(({ score }) => score >= top * ENOUGH);
    return { keys: found.sort((a, b) => b.score - a.score).map(({ key }) => key), closest: [] };
  }
  const nearest = [...rated].sort((a, b) => b.near - a.near).slice(0, 3);
  return { keys: [], closest: nearest.map(({ key }) => key) };
}

export const findActions = (query: string, list: readonly Searchable[]): Promise<Found> =>
  Promise.resolve(match(query, list));
