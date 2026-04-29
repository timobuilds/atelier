import { copyFileSync, existsSync } from "node:fs";

import type Database from "better-sqlite3";

import migration001 from "./migrations/001_initial.sql?raw";
import migration002 from "./migrations/002_display_name.sql?raw";
import migration003 from "./migrations/003_project_vision.sql?raw";
import migration004 from "./migrations/004_api_usage.sql?raw";
import migration005 from "./migrations/005_gen_runs.sql?raw";

interface Migration {
  filename: string;
  sql: string;
}

/** Ordered list of migrations. Add new entries here AND keep filenames lex-sorted.
 *  The file-on-disk also exists for editor tooling; the bundled string is the
 *  source of truth at runtime. */
const MIGRATIONS: Migration[] = [
  { filename: "001_initial.sql", sql: migration001 },
  { filename: "002_display_name.sql", sql: migration002 },
  { filename: "003_project_vision.sql", sql: migration003 },
  { filename: "004_api_usage.sql", sql: migration004 },
  { filename: "005_gen_runs.sql", sql: migration005 },
];

/** Apply all pending SQL migrations. Idempotent.
 *
 * Backs up the database file once (the first time we'd apply any migration)
 * to `<dbPath>.bak-<isodate>`, then runs each pending migration in a single
 * transaction per file. */
export function runMigrations(
  db: Database.Database,
  dbPath: string,
  options: { fresh?: boolean } = {},
): { applied: string[] } {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename   TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
  `);

  const appliedRows = db
    .prepare("SELECT filename FROM schema_migrations")
    .all() as { filename: string }[];
  const alreadyApplied = new Set(appliedRows.map((r) => r.filename));

  const pending = MIGRATIONS.filter((m) => !alreadyApplied.has(m.filename));
  if (pending.length === 0) return { applied: [] };

  // Backup before applying — but skip on a brand-new DB (nothing to lose).
  if (!options.fresh && existsSync(dbPath)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const backupPath = `${dbPath}.bak-${stamp}`;
    try {
      copyFileSync(dbPath, backupPath);
      console.log(`[db] backup → ${backupPath}`);
    } catch (err) {
      console.warn(`[db] backup failed: ${String(err)}`);
    }
  }

  const insertApplied = db.prepare(
    "INSERT INTO schema_migrations (filename, applied_at) VALUES (?, ?)",
  );

  for (const migration of pending) {
    const apply = db.transaction(() => {
      db.exec(migration.sql);
      insertApplied.run(migration.filename, new Date().toISOString());
    });
    try {
      apply();
      console.log(`[db] applied ${migration.filename}`);
    } catch (err) {
      console.error(`[db] migration ${migration.filename} failed:`, err);
      throw err;
    }
  }

  return { applied: pending.map((m) => m.filename) };
}
