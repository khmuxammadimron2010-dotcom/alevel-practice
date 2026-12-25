// Copy data between two databases of THIS app, as a JSON file. Used by:
//   scripts/db-export.mjs  (database -> file)      scripts/db-import.mjs  (file -> an empty database)
// Two uses:
//   * "content": move your classes, subjects, topics, questions, mark schemes and question pictures to a new
//     database (for example from Neon to Railway) without re-uploading anything;
//   * "all": a full backup you can restore (also students, their tests, answers and AI usage).
//
// Plain JavaScript so you can run it with `node`. tests/db-copy.test.ts runs these same functions on two
// in-memory databases. `db` is anything with query(text, params) => Promise<{ rows }> (a pg Client, or PGlite).

export const DUMP_FORMAT = "alevel-practice-dump-1";

// Parents first, so every foreign key finds its parent when the rows are inserted.
export const CONTENT_TABLES = ["classes", "subjects", "topics", "questions", "mark_schemes", "question_images"];
// site_* = "Personalize your website" (look of the site, uploaded pictures, who changed what). They point at users, so they come after it.
// user_avatars = personal pictures (right after users, which they point at). Neither it nor the site_* tables are in the content copy: site_images / site_settings point at the old database's users (created_by / updated_by).
// books* = the Books section (rows only: an uploaded PDF itself lives in file storage, e.g. a Cloudflare R2 bucket, and is NOT in this backup).
// books point at users (created_by), subjects and classes, so they come last; book_classes / book_covers point at books. Not in the content copy.
// teacher_subjects = which subjects each teacher checks (points at users and subjects, so after both). attempts.checked_by
// points at users too and needs nothing special: attempts come after users.
export const ALL_TABLES = [...CONTENT_TABLES, "users", "student_visits", "user_avatars", "teacher_subjects", "attempts", "answers", "ai_usage", "site_settings", "site_images", "site_settings_audit", "books", "book_classes", "book_covers", "books_audit", "question_drafts"];

// Columns of CONTENT tables that point at users (who owns / retired a question). Users are inserted AFTER questions, so these are
// left empty at first and filled in once the users are there. A dump without users (the content copy) leaves them empty: the new
// database has other people. (retired_at is an ordinary column, so a retired question stays retired.)
const USER_LINKS = { questions: ["owner_id", "retired_by"] };

const q = async (db, text, params = []) => (await db.query(text, params)).rows;
const quote = (name) => `"${name.replace(/"/g, '""')}"`;
const assertKnown = (table) => {
  if (!ALL_TABLES.includes(table)) throw new Error(`Unknown table "${table}".`);
};

/** The columns of a table that can be written (generated columns, like questions.text_hash, are worked out by the database). */
async function writableColumns(db, table) {
  const rows = await q(
    db,
    `SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = $1 AND is_generated = 'NEVER'
      ORDER BY ordinal_position`,
    [table],
  );
  return rows.map((r) => r.column_name);
}

/** Read the tables into one object: { format, createdAt, tables: { name: [row, ...] } }. */
export async function exportTables(db, tables) {
  const dump = { format: DUMP_FORMAT, createdAt: new Date().toISOString(), tables: {} };
  for (const table of tables) {
    assertKnown(table);
    const columns = await writableColumns(db, table);
    if (columns.length === 0) throw new Error(`Table "${table}" was not found. Has the app been started once against this database?`);
    const list = columns.map(quote).join(", ");
    // The first column is the primary key (id / question_id / day) in every table, so this order is stable.
    const rows = await q(db, `SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY ${quote(columns[0])}), '[]'::jsonb) AS rows FROM (SELECT ${list} FROM ${quote(table)}) t`);
    const value = rows[0].rows;
    dump.tables[table] = typeof value === "string" ? JSON.parse(value) : value;
  }
  return dump;
}

/** How many rows each table of the dump has. */
export function summarize(dump) {
  return Object.fromEntries(Object.entries(dump.tables).map(([name, rows]) => [name, rows.length]));
}

/**
 * Put a dump into a database that is EMPTY of that data. Everything happens in one transaction: if anything
 * is wrong nothing is written. Ids are kept (so questions keep their ids), then the id counters are moved
 * past the highest id so new rows never clash.
 *
 * Refuses when a table of the dump already has rows. One exception: when the dump contains `users`, the
 * teacher account the app made on its first start is replaced by the one in the dump (but only if nothing
 * else - no student, test or answer - exists yet).
 */
export async function importDump(db, dump) {
  if (!dump || dump.format !== DUMP_FORMAT || typeof dump.tables !== "object") throw new Error("This file is not a dump made by db-export.mjs.");
  const tables = ALL_TABLES.filter((t) => dump.tables[t] !== undefined);
  for (const t of Object.keys(dump.tables)) assertKnown(t);

  await db.query("BEGIN");
  try {
    for (const table of tables) {
      let existing = Number((await q(db, `SELECT count(*)::int AS n FROM ${quote(table)}`))[0].n);
      if (table === "users" && existing > 0) {
        // Only the auto-created teacher may be there; it is replaced by the dump's users.
        const others = Number((await q(db, "SELECT count(*)::int AS n FROM users WHERE role <> 'admin'"))[0].n);
        if (others === 0) {
          await db.query("DELETE FROM users WHERE role = 'admin'");
          existing = 0;
        }
      }
      if (existing > 0) throw new Error(`The target database already has ${existing} row(s) in "${table}". Import only into a fresh, empty database (nothing is written).`);
    }

    for (const table of tables) {
      const rows = dump.tables[table];
      if (rows.length === 0) continue;
      const writable = await writableColumns(db, table);
      const fromDump = Object.keys(rows[0]);
      const unknown = fromDump.filter((c) => !writable.includes(c));
      if (unknown.length > 0) {
        throw new Error(`The file has column(s) "${unknown.join(", ")}" in "${table}" that the target database does not have. Start the app (it updates the database) with the same or a newer version, then try again.`);
      }
      const list = fromDump.map(quote).join(", ");
      // jsonb_populate_recordset turns the JSON back into proper typed rows (dates, bytea pictures, jsonb ...).
      // OVERRIDING SYSTEM VALUE lets us keep the original ids of identity columns.
      const links = USER_LINKS[table] ?? [];
      const withoutLinks = rows.map((row) => ({ ...row, ...Object.fromEntries(links.filter((c) => c in row).map((c) => [c, null])) }));
      await db.query(
        `INSERT INTO ${quote(table)} (${list}) OVERRIDING SYSTEM VALUE
         SELECT ${list} FROM jsonb_populate_recordset(null::${quote(table)}, $1::jsonb)`,
        [JSON.stringify(withoutLinks)],
      );
    }

    // Now that the users exist, put back the columns that point at them (only when the dump brought its own users).
    if (dump.tables.users !== undefined) {
      for (const [table, links] of Object.entries(USER_LINKS)) {
        const rows = dump.tables[table] ?? [];
        for (const column of links) {
          if (rows.length === 0 || !(column in rows[0])) continue; // an older dump without this column
          await db.query(
            `UPDATE ${quote(table)} t SET ${quote(column)} = d.${quote(column)}
               FROM jsonb_populate_recordset(null::${quote(table)}, $1::jsonb) d
              WHERE t.id = d.id AND d.${quote(column)} IS NOT NULL`,
            [JSON.stringify(rows)],
          );
        }
      }
    }

    // Move the id counters past the highest imported id.
    for (const table of tables) {
      if (!(await writableColumns(db, table)).includes("id")) continue; // mark_schemes, question_images, ai_usage have no id counter
      const seq = (await q(db, "SELECT pg_get_serial_sequence($1, 'id') AS seq", [`public.${table}`]))[0].seq;
      if (!seq) continue;
      await db.query(`SELECT setval($1, (SELECT coalesce(max(id), 1) FROM ${quote(table)}), (SELECT count(*) > 0 FROM ${quote(table)}))`, [seq]);
    }
    await db.query("COMMIT");
  } catch (err) {
    await db.query("ROLLBACK").catch(() => {});
    throw err;
  }
  return summarize({ tables: Object.fromEntries(tables.map((t) => [t, dump.tables[t]])) });
}
