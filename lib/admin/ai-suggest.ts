// "Ask AI for a suggestion" on the teacher's check page. STAFF code (it reads the marking scheme). The suggestion is only
// returned to the teacher's screen: nothing is saved, and the student never sees it.
import { query } from "../db";
import { addUsage } from "../marking/queue";
import { validateAiMark } from "../marking/ai-result";
import { createOpenRouterMarker, DEFAULT_OPENROUTER_MODEL, openRouterConfigured } from "../marking/openrouter-marker";
import type { Marker } from "../marking/ai-marker";
import { getCheckAccess } from "./checking";

import type { SuggestResult } from "../ai-suggest-types";

let override: Marker | null = null;
/** Tests plug in a fake marker (the real network is never used in tests). */
export function __setSuggestMarker(m: Marker | null): void {
  override = m;
}

export { openRouterConfigured };

export async function suggestForAnswer(viewerId: number, attemptId: number, answerId: number): Promise<SuggestResult> {
  const notFound: SuggestResult = { ok: false, error: "That answer was not found." };
  const access = await getCheckAccess(viewerId, attemptId); // the same "may this person check this test" rule as the page
  if (!access || access.state === "done") return notFound;
  const rows = await query<{ answer_text: string; text: string; max_marks: number; points: string[] | null; scheme_image: Uint8Array | null; question_image: Uint8Array | null; sent: boolean }>(
    `SELECT ans.answer_text, q.text, q.max_marks, m.points, m.image AS scheme_image, qi.data AS question_image, (ans.sent_at IS NOT NULL) AS sent
       FROM answers ans JOIN questions q ON q.id = ans.question_id
       LEFT JOIN mark_schemes m ON m.question_id = q.id
       LEFT JOIN question_images qi ON qi.question_id = q.id
      WHERE ans.id = $1 AND ans.attempt_id = $2`,
    [answerId, attemptId],
  );
  const r = rows[0];
  if (!r || (access.inProgress && !r.sent)) return notFound;
  if (!r.answer_text.trim()) return { ok: false, error: "The answer is empty: it starts at 0." };

  const marker =
    override ??
    (openRouterConfigured()
      ? createOpenRouterMarker({ apiKey: process.env.OPENROUTER_API_KEY!.trim(), model: process.env.OPENROUTER_MODEL?.trim() || DEFAULT_OPENROUTER_MODEL })
      : null);
  if (!marker) return { ok: false, error: "The AI helper is not set up." };

  try {
    const out = await marker.mark({
      questionText: r.text,
      maxMarks: r.max_marks,
      questionImage: r.question_image ? Buffer.from(r.question_image) : null,
      schemePoints: r.points,
      schemeImage: r.scheme_image ? Buffer.from(r.scheme_image) : null,
      answerText: r.answer_text,
    });
    await addUsage(out.usage).catch(() => undefined);
    const v = validateAiMark(out.raw, { maxMarks: r.max_marks, schemePoints: r.points, answerText: r.answer_text });
    if (!v.ok) return { ok: false, error: "The AI sent an answer that could not be used. Mark this one yourself." };
    return { ok: true, suggestion: { mark: v.value.mark, maxMarks: r.max_marks, feedback: v.value.feedback, points: v.value.awardedPoints, needsReview: v.value.needsReview, reason: v.value.reviewReason } };
  } catch {
    return { ok: false, error: "The AI helper could not be reached. Mark this one yourself." };
  }
}
