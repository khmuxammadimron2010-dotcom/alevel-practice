// Test helper: start a real (unfinished) attempt for a student, the way the site does, and return its id.
import { startOrResumeAttempt } from "@/lib/student/attempts";
import type { World } from "./security/env";

export async function getStartedAttempt(w: World, studentId: number): Promise<number> {
  const r = await startOrResumeAttempt(studentId, w.topicId, null);
  if (!r.ok) throw new Error("could not start a test");
  return r.attemptId;
}
