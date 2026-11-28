// A stand-in Main Admin for tests that save questions: saving a question now records WHO saved it (questions.owner_id is a real
// foreign key to users), so these tests need a real user row to act as. It only ever touches the throw-away in-memory database
// (tests/helpers/pglite.ts); nothing here can reach a real database.
import { memoryDb } from "./pglite";

export async function testAdmin(): Promise<{ id: number; role: "admin" }> {
  const db = await memoryDb();
  const rows = (
    await db.run(
      `INSERT INTO users (email, name, password_hash, role) VALUES ('test-admin@test.invalid', 'Test Admin', 'not-a-real-hash', 'admin')
       ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
    )
  ).rows;
  return { id: rows[0].id as number, role: "admin" };
}
