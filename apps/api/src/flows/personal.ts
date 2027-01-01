import type { PersonalColor, PersonalItem, PersonalizationRequest } from "@devmirror/shared";
import type { Pool } from "pg";
import { CODE_ROLES, type CodeRole } from "../scanner/facts.js";

/** What users change on the map: positions, sizes, colors, hidden items and notes. */

export const MAX_PERSONAL_ITEMS = 1_000;
export const MAX_NOTE_LENGTH = 2_000;
/** The body of a save. The items as PostgreSQL writes them may be longer (migration). */
export const PERSONAL_BODY_LIMIT = 1_000_000;
const MAX_PATH_BYTES = 1_024;
const MAX_POSITION = 1_000_000;
const MIN_SIZE = 1;
const MAX_SIZE = 10_000;
const MAX_VERSION = 2_147_483_646;

export const PERSONAL_COLORS = [
  "gray",
  "red",
  "orange",
  "yellow",
  "green",
  "blue",
  "purple",
  "pink",
] as const satisfies readonly PersonalColor[];

type JsonRecord = Record<string, unknown>;

/** An object with exactly these fields. */
const record = (value: unknown, fields: readonly string[]): JsonRecord | undefined =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.keys(value).length === fields.length &&
  fields.every((field) => Object.hasOwn(value, field))
    ? (value as JsonRecord)
    : undefined;

const isNumber = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && value >= min && value <= max;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
// Lines and tabs belong into a note, nothing else that cannot be seen.
// eslint-disable-next-line no-control-regex
const NOTE_CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;

/** Half of a character pair would be refused by PostgreSQL. */
const isWellFormed = (value: string) => Buffer.from(value, "utf8").toString("utf8") === value;

const isPath = (value: unknown): value is string =>
  typeof value === "string" &&
  value !== "" &&
  Buffer.byteLength(value) <= MAX_PATH_BYTES &&
  isWellFormed(value) &&
  !CONTROL.test(value);

/** Something that a person or an AI wrote: lines and tabs, and no other control characters. */
export const isPlainText = (value: unknown, most: number): value is string =>
  typeof value === "string" &&
  value.length <= most &&
  isWellFormed(value) &&
  !NOTE_CONTROL.test(value);

const isNote = (value: unknown): value is string => isPlainText(value, MAX_NOTE_LENGTH);

/** Nobody sees less than a hundredth, and PostgreSQL writes `5e-324` with 326 characters. */
const rounded = (value: number) => Math.round(value * 100) / 100 || 0;

/** Undefined if it is not valid; null is "nothing changed". */
function pair<A extends string, B extends string>(
  value: unknown,
  [a, b]: readonly [A, B],
  min: number,
  max: number,
): Record<A | B, number> | null | undefined {
  if (value === null) return null;
  const given = record(value, [a, b]);
  const first = given?.[a];
  const second = given?.[b];
  return isNumber(first, min, max) && isNumber(second, min, max)
    ? ({ [a]: rounded(first), [b]: rounded(second) } as Record<A | B, number>)
    : undefined;
}

function parseItem(value: unknown): PersonalItem | undefined {
  const item = record(value, ["path", "role", "position", "size", "color", "hidden", "note"]);
  if (!item) return undefined;
  const { path, role, color, hidden, note } = item;
  const position = pair(item.position, ["x", "y"], -MAX_POSITION, MAX_POSITION);
  const size = pair(item.size, ["width", "height"], MIN_SIZE, MAX_SIZE);

  if (
    // The empty path is everything with this role: the whole territory on the map.
    !(path === "" || isPath(path)) ||
    !CODE_ROLES.includes(role as CodeRole) ||
    position === undefined ||
    size === undefined ||
    !(color === null || PERSONAL_COLORS.includes(color as PersonalColor)) ||
    typeof hidden !== "boolean" ||
    !isNote(note)
  ) {
    return undefined;
  }

  return {
    path,
    role: role as CodeRole,
    position,
    size,
    color: color as PersonalColor | null,
    hidden,
    note,
  };
}

/** Each item once and complete; otherwise undefined. */
function parseItems(values: unknown): PersonalItem[] | undefined {
  if (!Array.isArray(values) || values.length > MAX_PERSONAL_ITEMS) return undefined;

  const items: PersonalItem[] = [];
  const seen = new Set<string>();

  for (const value of values as unknown[]) {
    const item = parseItem(value);
    const key = item && `${item.role}\0${item.path}`;
    if (!item || seen.has(key as string)) return undefined;
    seen.add(key as string);
    items.push(item);
  }

  return items;
}

/** Exactly { version, items }, and `previous` if it is needed; otherwise undefined. */
export function parsePersonalization(body: unknown): PersonalizationRequest | undefined {
  const given =
    record(body, ["version", "items"]) ?? record(body, ["version", "items", "previous"]);

  if (!given || !isNumber(given.version, 0, MAX_VERSION) || !Number.isInteger(given.version)) {
    return undefined;
  }

  const items = parseItems(given.items);
  const previous = Object.hasOwn(given, "previous") ? parseItems(given.previous) : null;

  if (!items || previous === undefined) return undefined;
  return { version: given.version, items, ...(previous && { previous }) };
}

export interface Personalization {
  version: number;
  items: PersonalItem[];
}

/** Every statement names the user and asks for a repository that still exists for them. */
export function createPersonalService(pool: Pool) {
  return {
    /** Version 0 if nothing was saved yet; undefined without such a repository. */
    async load(userId: string, repositoryId: string): Promise<Personalization | undefined> {
      const result = await pool.query<Personalization>(
        `SELECT COALESCE(personal.version, 0) AS version, COALESCE(personal.items, '[]') AS items
         FROM repositories AS repository
         LEFT JOIN personalizations AS personal
           ON personal.repository_id = repository.id AND personal.user_id = repository.owner_user_id
         WHERE repository.owner_user_id = $1 AND repository.id = $2
           AND repository.delete_requested_at IS NULL`,
        [userId, repositoryId],
      );
      return result.rows[0];
    },

    /**
     * Replaces everything, if nobody saved since `version`: one statement decides,
     * so of two saves at the same time only one succeeds. The new version, or
     * undefined.
     *
     * A page that goes away cannot wait for its last save. It sends the next one with
     * what that save sent as `previous`: if it came first, and nothing after it, this
     * is no change of somebody else. If it comes later, its version is too old.
     */
    async save(
      userId: string,
      repositoryId: string,
      { version, items, previous }: PersonalizationRequest,
    ): Promise<number | undefined> {
      const own = previous === undefined ? null : JSON.stringify(previous);
      const values = [userId, repositoryId, JSON.stringify(items), own];
      const mine = `SELECT owner_user_id, id FROM repositories
                    WHERE owner_user_id = $1 AND id = $2 AND delete_requested_at IS NULL`;
      const result =
        version === 0
          ? await pool.query<{ version: number }>(
              `INSERT INTO personalizations (user_id, repository_id, version, items)
               SELECT owner_user_id, id, 1, $3::jsonb FROM (${mine}) AS repository
               ON CONFLICT (user_id, repository_id) DO UPDATE
                 SET version = personalizations.version + 1, items = EXCLUDED.items,
                     updated_at = now()
                 WHERE personalizations.version = 1 AND personalizations.items = $4::jsonb
               RETURNING version`,
              values,
            )
          : await pool.query<{ version: number }>(
              `UPDATE personalizations SET version = version + 1, items = $3::jsonb,
                      updated_at = now()
               WHERE (user_id, repository_id) IN (${mine})
                 AND (version = $5 OR (version = $5 + 1 AND items = $4::jsonb))
               RETURNING version`,
              [...values, version],
            );
      return result.rows[0]?.version;
    },
  };
}

export type PersonalService = ReturnType<typeof createPersonalService>;
