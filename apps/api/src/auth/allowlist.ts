import type { Pool } from "pg";
import { type OwnerIdentity, isValidGitHubId, isValidOwnerEmail } from "./config.js";

/**
 * The access allowlist (Section 8). Under the owner-only gate (ADR 0002) the
 * only entries that may be added are the configured owner's own identifiers;
 * the application also ignores any other row (session-store.ts), so a row
 * inserted directly in SQL grants nothing.
 */

export type AllowlistType = "email" | "github-id";

const COLUMN_TYPE: Record<AllowlistType, "email" | "github_id"> = {
  email: "email",
  "github-id": "github_id",
};

export function isAllowlistType(value: string): value is AllowlistType {
  return value === "email" || value === "github-id";
}

export function isValidAllowlistValue(type: AllowlistType, value: string): boolean {
  return type === "email" ? isValidOwnerEmail(value) : isValidGitHubId(value);
}

/** True only if the value is the configured owner's identifier of that type. */
export function isOwnerIdentifier(
  owner: OwnerIdentity,
  type: AllowlistType,
  value: string,
): boolean {
  const ownerValue = type === "email" ? owner.email : owner.githubId;

  // Both are canonical strings (lowercase email, decimal digits without
  // leading zeros), so exact string equality is the comparison; GitHub IDs
  // are never converted to numbers.
  return ownerValue !== undefined && ownerValue === value;
}

export interface AllowlistEntry {
  type: AllowlistType;
  identifier: string;
  addedBy: string;
  createdAt: Date;
}

export interface AllowlistStore {
  /** Returns true if a row was added, false if it was already there. */
  add(type: AllowlistType, identifier: string, addedBy: string): Promise<boolean>;
  /** Returns true if a row was removed. */
  remove(type: AllowlistType, identifier: string): Promise<boolean>;
  list(): Promise<AllowlistEntry[]>;
}

export function createPostgresAllowlistStore(pool: Pool): AllowlistStore {
  return {
    async add(type, identifier, addedBy) {
      const result = await pool.query(
        `INSERT INTO access_allowlist (identifier_type, identifier, added_by)
         VALUES ($1, $2, $3)
         ON CONFLICT (identifier_type, identifier) DO NOTHING`,
        [COLUMN_TYPE[type], identifier, addedBy],
      );

      return result.rowCount === 1;
    },

    async remove(type, identifier) {
      const result = await pool.query(
        "DELETE FROM access_allowlist WHERE identifier_type = $1 AND identifier = $2",
        [COLUMN_TYPE[type], identifier],
      );

      return result.rowCount === 1;
    },

    async list() {
      const result = await pool.query<{
        identifier_type: "email" | "github_id";
        identifier: string;
        added_by: string;
        created_at: Date;
      }>(
        "SELECT identifier_type, identifier, added_by, created_at FROM access_allowlist ORDER BY created_at, identifier",
      );

      return result.rows.map((row) => ({
        type: row.identifier_type === "email" ? "email" : "github-id",
        identifier: row.identifier,
        addedBy: row.added_by,
        createdAt: row.created_at,
      }));
    },
  };
}
