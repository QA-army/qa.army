// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import { readFile } from "node:fs/promises";
import pg from "pg";

/** Open a PostgreSQL store or inject an in-process PGlite instance for local verification. */
export async function openStore({ connectionString, pglite } = {}) {
  if (!pglite && !connectionString) throw new Error("DATABASE_URL is required");
  const pool = pglite ? undefined : new pg.Pool({ connectionString });
  // An idle client can be closed by PostgreSQL (restart, admin action). Without a listener the
  // pool's error event crashes the process; the pool already discards that client.
  pool?.on("error", error => console.error("QA.army database connection closed:", error.message));
  const store = {
    query: (sql, params = []) => (pglite ?? pool).query(sql, params),
    async transaction(fn) {
      if (pglite) return pglite.transaction(fn);
      const client = await pool.connect();
      let releaseError;
      try {
        await client.query("BEGIN");
        const result = await fn(client);
        await client.query("COMMIT");
        return result;
      } catch (error) {
        try { await client.query("ROLLBACK"); } catch (rollbackError) { releaseError = rollbackError; }
        throw error;
      } finally {
        client.release(releaseError);
      }
    },
    close: () => pglite ? pglite.close() : pool.end(),
  };
  try {
    const schema = await readFile(new URL("./schema.sql", import.meta.url), "utf8");
    await store.transaction(async (tx) => {
      if (pglite) return tx.exec(schema);
      // API and worker can start together against a new database.
      await tx.query("SELECT pg_advisory_xact_lock(15420, 1)");
      await tx.query(schema);
    });
    return store;
  } catch (error) {
    await store.close();
    throw error;
  }
}
