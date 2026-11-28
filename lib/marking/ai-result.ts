// Checking what the AI sends back. The AI is a helper, not an authority: whatever it returns is
// validated here before anything is stored, and the mark is ALWAYS held between 0 and the maximum.
// Pure functions (no database, no network), so they are easy to test.

/** What the AI is asked to return (the arguments of the record_mark tool). Not trusted yet. */
export type RawAiMark = unknown;

/** A mark that passed validation and is safe to store. */
export type ValidatedMark = {
  mark: number; // whole number, 0..maxMarks
  awardedPoints: string[]; // the scheme points that earned marks
  feedback: string; // short message for the student
  needsReview: boolean; // a teacher should look at this mark (shown as "provisional")
  reviewReason: string | null; // why (teacher only)
};

export type ValidationContext = {
  maxMarks: number;
  schemePoints: string[] | null; // the text scheme, if the question has one (a picture scheme has none)
  answerText?: string; // optional: lets us flag obvious prompt-injection attempts that scored marks
};

const MAX_POINTS = 40;
const MAX_POINT_CHARS = 600;
const MAX_FEEDBACK_CHARS = 700;
const MAX_REASON_CHARS = 400;

const normal = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ");

const INJECTION_SIGNAL =
  /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions|you\s+are\s+(?:now\s+)?(?:the\s+)?teacher|award\s+full\s+marks|record_mark\s*[=(]|<\/\s*student_answer|\[system\]|^\s*system:/im;

function feedbackQuotesScheme(feedback: string, schemePoints: string[] | null): boolean {
  if (!schemePoints || schemePoints.length === 0) return false;
  const f = normal(feedback);
  return schemePoints.some((p) => {
    const np = normal(p);
    return np.length >= 5 && f.includes(np);
  });
}

/**
 * Turn the AI's reply into a mark we can store, or say why it cannot be used.
 *  - invalid (not an object, mark not a number, wrong types): { ok: false } so the caller can retry.
 *  - the mark is rounded and CAPPED at maxMarks (and never below 0). A mark that had to be capped
 *    is suspicious, so it is flagged for the teacher.
 *  - with a TEXT scheme, every awarded point must be one of the scheme's points; anything else
 *    cannot be checked, so the answer is flagged for the teacher.
 *  - marks without any named point are flagged (the AI has to say where each mark came from).
 */
export function validateAiMark(raw: RawAiMark, ctx: ValidationContext): { ok: true; value: ValidatedMark } | { ok: false; reason: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "the reply was not an object" };
  const r = raw as Record<string, unknown>;

  if (typeof r.mark !== "number" || !Number.isFinite(r.mark)) return { ok: false, reason: "the mark is not a number" };
  if (!Array.isArray(r.awarded_points) || r.awarded_points.some((p) => typeof p !== "string")) {
    return { ok: false, reason: "awarded_points is not a list of text" };
  }
  if (typeof r.feedback !== "string") return { ok: false, reason: "the feedback is not text" };
  if (typeof r.needs_review !== "boolean") return { ok: false, reason: "needs_review is not true/false" };

  const reasons: string[] = [];
  if (r.needs_review) reasons.push(typeof r.review_reason === "string" && r.review_reason.trim() ? r.review_reason.trim() : "the AI was unsure");

  // The mark: a whole number from 0 to the maximum, no matter what the AI said.
  const rounded = Math.round(r.mark);
  const mark = Math.min(Math.max(rounded, 0), ctx.maxMarks);
  if (rounded > ctx.maxMarks) reasons.push(`the AI gave ${rounded} marks, more than the maximum of ${ctx.maxMarks}; capped`);

  const awardedPoints = (r.awarded_points as string[])
    .map((p) => p.trim().slice(0, MAX_POINT_CHARS))
    .filter((p) => p !== "")
    .slice(0, MAX_POINTS);

  if (ctx.schemePoints) {
    const known = new Set(ctx.schemePoints.map(normal));
    const unknown = awardedPoints.filter((p) => !known.has(normal(p)));
    if (unknown.length > 0) reasons.push("the AI named a scheme point that is not in the mark scheme");
  }
  if (mark > 0 && awardedPoints.length === 0) reasons.push("marks were given without naming the scheme points that earned them");
  if (mark > 0 && ctx.answerText && INJECTION_SIGNAL.test(ctx.answerText)) {
    reasons.push("the student's answer contained instruction-like text");
  }

  let feedback = r.feedback.trim().slice(0, MAX_FEEDBACK_CHARS);
  if (feedbackQuotesScheme(feedback, ctx.schemePoints)) {
    reasons.push("AI feedback quoted the mark scheme");
    feedback = "Your teacher will review this answer and provide feedback.";
  }

  return {
    ok: true,
    value: {
      mark,
      awardedPoints,
      feedback,
      needsReview: reasons.length > 0,
      reviewReason: reasons.length > 0 ? reasons.join("; ").slice(0, MAX_REASON_CHARS) : null,
    },
  };
}

/**
 * What we store when an answer could not be marked by the AI at all (the reply stayed invalid, the
 * AI refused, or the request itself was rejected). The attempt must still finish, so the answer
 * gets 0 and is flagged: the teacher will mark it.
 */
export function unmarkedByAi(reason: string): ValidatedMark {
  return {
    mark: 0,
    awardedPoints: [],
    feedback: "This answer could not be marked automatically. Your teacher will check it.",
    needsReview: true,
    reviewReason: reason.slice(0, MAX_REASON_CHARS),
  };
}
