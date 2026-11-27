// Class list used on the public register page. Contains no marking data.
import { query } from "./db";

export type ClassRow = { id: number; name: string };

export async function listClasses(): Promise<ClassRow[]> {
  return query<ClassRow>("SELECT id, name FROM classes ORDER BY name");
}
