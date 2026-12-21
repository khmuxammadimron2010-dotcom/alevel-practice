// Admin-side student list. Only call this from admin pages.
// It never selects password hashes: only the columns listed below leave the database.
import { query } from "../db";
import { containsPattern } from "./sql";

export const STUDENTS_PAGE_SIZE = 100;

export type StudentRow = {
  id: number;
  name: string;
  avatarVersion: number | string | null; // only the picture's version number, never the picture
  email: string;
  classId: number | null;
  className: string | null;
  createdAt: Date;
  testsFinished: number; // finished ('done') tests only
  averagePercent: number | null; // average of those tests' percentages; null = none yet
};

export type StudentFilters = { classId?: number; search?: string; page: number };

/**
 * One query gives the page of students AND the total number of matches
 * (count(*) OVER () is the total before LIMIT), so the page stays fast with
 * hundreds of students: no query per student.
 * Uses users_class_idx for the class filter; a name/email search over a few hundred
 * rows is cheap without an index.
 *
 * Each student's "tests finished" and "average %" come from ONE grouped sub-query that only looks at
 * the attempts of the students on this page (attempts_user_idx), and only counts status 'done'.
 * The average is the average of each test's rounded percentage: the same rule as lib/progress.ts.
 */
export async function listStudents(filters: StudentFilters): Promise<{ rows: StudentRow[]; total: number }> {
  // People from outside the school appear here only once approved (the waiting ones are on /admin/outside).
  const where: string[] = ["u.role = 'student'", "(NOT u.is_outside OR u.outside_status = 'approved')"];
  const params: unknown[] = [];
  if (filters.classId) {
    params.push(filters.classId);
    where.push(`u.class_id = $${params.length}`);
  }
  if (filters.search) {
    params.push(containsPattern(filters.search));
    where.push(`(u.name ILIKE $${params.length} OR u.email ILIKE $${params.length})`);
  }
  const page = Number.isSafeInteger(filters.page) && filters.page >= 1 ? Math.min(filters.page, 100_000) : 1;

  const found = await query<StudentRow & { total: number }>(
    `WITH page AS (
       SELECT u.id, u.name, u.avatar_version, u.email, u.class_id, c.name AS class_name, u.created_at,
              (count(*) OVER ())::int AS total
         FROM users u LEFT JOIN classes c ON c.id = u.class_id
        WHERE ${where.join(" AND ")}
        ORDER BY lower(u.name), u.id
        LIMIT ${STUDENTS_PAGE_SIZE} OFFSET ${(page - 1) * STUDENTS_PAGE_SIZE}
     )
     SELECT p.id, p.name, p.avatar_version AS "avatarVersion", p.email, p.class_id AS "classId", p.class_name AS "className",
            p.created_at AS "createdAt", p.total,
            coalesce(st.tests, 0)::int AS "testsFinished", st.average AS "averagePercent"
       FROM page p
       LEFT JOIN (
         SELECT a.user_id, count(*)::int AS tests,
                round(avg(round(100.0 * a.total_mark / a.max_total)))::int AS average
           FROM attempts a
          WHERE a.status = 'done' AND a.total_mark IS NOT NULL AND a.max_total > 0
            AND a.user_id IN (SELECT id FROM page)
          GROUP BY a.user_id
       ) st ON st.user_id = p.id
      ORDER BY lower(p.name), p.id`,
    params,
  );

  if (found.length > 0) {
    return { rows: found.map(({ total: _total, ...row }) => row), total: found[0].total };
  }
  // No rows: either nobody matches, or the page number is past the end. Only in the
  // second case is the total not zero, so count separately (rare). An empty FIRST page means nobody matches.
  if (page === 1) return { rows: [], total: 0 };
  const [{ count }] = await query<{ count: number }>(
    `SELECT count(*)::int AS count FROM users u WHERE ${where.join(" AND ")}`,
    params,
  );
  return { rows: [], total: count };
}
