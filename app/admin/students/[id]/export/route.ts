import { requireStaff } from "@/lib/auth";
import { getStudentInfo, listAllStudentAttempts } from "@/lib/admin/student-detail";
import { STUDENT_ATTEMPTS_HEADER, csvResponse, safeFileName, studentAttemptRows } from "@/lib/admin/export-csv";

export const dynamic = "force-dynamic"; // always fresh numbers, never a cached copy

// Staff only: one student's attempts as a CSV file (one row per attempt). A plain GET that only READS, so it changes nothing.
// requireStaff is the very first await. An id that is not a student (a teacher, the Main Admin, nobody) is "not found".
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  await requireStaff();
  const id = Number((await params).id);
  const student = Number.isInteger(id) && id > 0 ? await getStudentInfo(id) : null;
  if (!student) return new Response("Not found.", { status: 404 });

  const attempts = await listAllStudentAttempts(student.id);
  const today = new Date().toISOString().slice(0, 10);
  return csvResponse(safeFileName(student.name, "attempts", today), STUDENT_ATTEMPTS_HEADER, studentAttemptRows(student, attempts));
}
