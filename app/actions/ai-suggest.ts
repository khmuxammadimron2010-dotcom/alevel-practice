"use server";
// Staff action: ask the AI helper for a SUGGESTED mark for one answer. requireStaff() is the first await. The suggestion goes
// back to the teacher's screen only; nothing is saved.
import { requireStaff } from "@/lib/auth";
import { LIMITS, consumeRateLimit } from "@/lib/rate-limit";
import { parseCheckId } from "@/lib/admin/checking";
import { suggestForAnswer } from "@/lib/admin/ai-suggest";
import type { SuggestResult } from "@/lib/ai-suggest-types";

export async function suggestMarkAction(attemptIdRaw: unknown, answerIdRaw: unknown): Promise<SuggestResult> {
  const staff = await requireStaff();
  const asText = (v: unknown) => (typeof v === "number" ? String(v) : v); // the browser sends numbers
  const attemptId = parseCheckId(asText(attemptIdRaw));
  const answerId = parseCheckId(asText(answerIdRaw));
  if (!attemptId || !answerId) return { ok: false, error: "That answer was not found." };
  if (!(await consumeRateLimit(`suggest:user:${staff.id}`, LIMITS.aiSuggestionsPerHour, 3600))) {
    return { ok: false, error: "Too many suggestions this hour. Please mark this one yourself or wait a little." };
  }
  return suggestForAnswer(staff.id, attemptId, answerId);
}
