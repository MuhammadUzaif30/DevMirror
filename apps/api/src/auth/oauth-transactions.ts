import type { Pool } from "pg";
import { SESSION_IDLE_TIMEOUT_MS } from "./session-service.js";

/**
 * One row per started sign-in (ADR 0002): random state (stored as SHA-256),
 * PKCE verifier, Google nonce, provider, intent, 10-minute expiry. The
 * browser holds the transaction ID in the __Host-dm_oauth cookie (the row is
 * keyed by its SHA-256). The callback consumes the row with DELETE ...
 * RETURNING, so it can be used once.
 */

/** A started sign-in is valid this long. */
export const OAUTH_TRANSACTION_TTL_MS = 10 * 60 * 1000;
/** Start refuses while this many unexpired transactions exist. */
export const OAUTH_TRANSACTION_CAP = 100;
/** Expired sessions and transactions are swept this often (and at startup). */
export const AUTH_SWEEP_INTERVAL_MS = 60 * 60 * 1000;

export type Provider = "google" | "github";

export interface NewOAuthTransaction {
  idHash: Buffer;
  stateHash: Buffer;
  codeVerifier: string;
  nonce: string | undefined;
  provider: Provider;
  now: Date;
}

export interface ConsumedOAuthTransaction {
  stateHash: Buffer;
  codeVerifier: string;
  nonce: string | undefined;
  provider: Provider;
  intent: "sign-in" | "link";
  expiresAt: Date;
}

export interface OAuthTransactionStore {
  /**
   * Deletes expired rows, then inserts the new one only while fewer than the
   * cap of unexpired rows exist. Returns false (nothing inserted) at the cap.
   */
  create(transaction: NewOAuthTransaction, cap: number): Promise<boolean>;
  /** Deletes and returns the row (single use), or undefined. */
  consume(idHash: Buffer): Promise<ConsumedOAuthTransaction | undefined>;
}

export function createPostgresOAuthTransactionStore(pool: Pool): OAuthTransactionStore {
  return {
    async create(transaction, cap) {
      await pool.query("DELETE FROM oauth_transactions WHERE expires_at <= $1", [transaction.now]);
      const result = await pool.query(
        `INSERT INTO oauth_transactions
           (id_hash, state_hash, code_verifier, nonce, provider, intent, created_at, expires_at)
         SELECT $1, $2, $3, $4, $5, 'sign-in', $6, $7
         WHERE (SELECT count(*) FROM oauth_transactions WHERE expires_at > $6) < $8`,
        [
          transaction.idHash,
          transaction.stateHash,
          transaction.codeVerifier,
          transaction.nonce ?? null,
          transaction.provider,
          transaction.now,
          new Date(transaction.now.getTime() + OAUTH_TRANSACTION_TTL_MS),
          cap,
        ],
      );

      return result.rowCount === 1;
    },

    async consume(idHash) {
      const result = await pool.query<{
        state_hash: Buffer;
        code_verifier: string;
        nonce: string | null;
        provider: Provider;
        intent: "sign-in" | "link";
        expires_at: Date;
      }>(
        `DELETE FROM oauth_transactions WHERE id_hash = $1
         RETURNING state_hash, code_verifier, nonce, provider, intent, expires_at`,
        [idHash],
      );
      const row = result.rows[0];

      return row === undefined
        ? undefined
        : {
            stateHash: row.state_hash,
            codeVerifier: row.code_verifier,
            nonce: row.nonce ?? undefined,
            provider: row.provider,
            intent: row.intent,
            expiresAt: row.expires_at,
          };
    },
  };
}

/** Deletes expired sessions (absolute or idle) and expired transactions. */
export async function sweepExpiredAuthRows(
  pool: Pool,
  now: Date,
): Promise<{ sessions: number; transactions: number }> {
  const sessions = await pool.query(
    "DELETE FROM sessions WHERE expires_at <= $1 OR last_seen_at <= $2",
    [now, new Date(now.getTime() - SESSION_IDLE_TIMEOUT_MS)],
  );
  const transactions = await pool.query("DELETE FROM oauth_transactions WHERE expires_at <= $1", [
    now,
  ]);

  return { sessions: sessions.rowCount ?? 0, transactions: transactions.rowCount ?? 0 };
}

/**
 * Runs the sweep at startup and then every AUTH_SWEEP_INTERVAL_MS. The timer
 * does not keep the process alive. Logs counts only. Returns a stop function.
 */
export function startAuthSweep(
  pool: Pool,
  {
    intervalMs = AUTH_SWEEP_INTERVAL_MS,
    clock = () => new Date(),
    log = (line: string) => console.info(line),
  }: { intervalMs?: number; clock?: () => Date; log?: (line: string) => void } = {},
): () => void {
  let stopped = false;

  const run = () => {
    if (stopped) {
      return;
    }

    sweepExpiredAuthRows(pool, clock()).then(
      ({ sessions, transactions }) =>
        log(
          `DevMirror API: auth sweep removed ${sessions} expired session(s) and ${transactions} expired sign-in transaction(s).`,
        ),
      (error: unknown) =>
        log(
          `DevMirror API: auth sweep failed (${error instanceof Error ? error.name : "unknown error"}).`,
        ),
    );
  };

  run();
  const timer = setInterval(run, intervalMs);
  timer.unref();

  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
