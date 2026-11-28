// Admin-side class queries. Only call these from admin pages / admin actions.
import { query } from "../db";

export type ClassWithCount = { id: number; name: string; students: number };

/** Every class with its student count (the Main Admin and every approved teacher see all classes). */
export async function listClassesWithCounts(): Promise<ClassWithCount[]> {
  return query<ClassWithCount>(
    `SELECT c.id, c.name, count(u.id)::int AS students
       FROM classes c LEFT JOIN users u ON u.class_id = c.id AND u.role = 'student'
      GROUP BY c.id ORDER BY c.name`,
  );
}

/** Returns an error message, or null on success. */
export async function createClass(name: string): Promise<string | null> {
  try {
    await query("INSERT INTO classes (name) VALUES ($1)", [name]);
    return null;
  } catch (err) {
    if ((err as { code?: string }).code === "23505") return `A class called "${name}" already exists.`;
    throw err;
  }
}

/** Returns an error message, or null on success. */
export async function renameClass(id: number, name: string): Promise<string | null> {
  try {
    await query("UPDATE classes SET name = $2 WHERE id = $1", [id, name]);
    return null;
  } catch (err) {
    if ((err as { code?: string }).code === "23505") return `A class called "${name}" already exists.`;
    throw err;
  }
}
