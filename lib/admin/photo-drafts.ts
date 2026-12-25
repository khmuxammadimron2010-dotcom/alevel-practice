// "AI types the photos" (see CLAUDE.md): the AI reads one photo question, the result waits in question_drafts, and only the Hakimov's
// click turns it into a text question (the photo question is then retired, nothing is deleted).
// Admin code (it reads the marking scheme): callers must call requireAdmin() first.
import { query, withTransaction } from "../db";
import { env } from "../env";
import { InvalidAiOutputError } from "../marking/ai-errors";
import type { AiUsage } from "../marking/ai-marker";
import { DEFAULT_OPENROUTER_MODEL, askOpenRouter, openRouterConfigured, parseJsonReply } from "../marking/openrouter-marker";
import { addUsage, tokensUsedToday } from "../marking/queue";
import { buildReaderMessages, checkDraft, cutDiagrams, growBox, readReply, type Box, type DraftContent, type PhotoQuestion } from "./photo-reader";
import { saveTwins } from "./text-versions";

export { openRouterConfigured };

export type ReadOutcome =
  | { result: "typed" } // a draft is waiting
  | { result: "problem"; reason: string } // this photo could not be typed; the reason is saved with it
  | { result: "gone" } // not a photo question in use (any more)
  | { result: "busy"; message: string } // try again a little later
  | { result: "stop"; message: string }; // no use going on now

type Ask = (q: PhotoQuestion) => Promise<{ text: string | null; cut?: boolean; usage: AiUsage }>;
let override: Ask | null = null;
/** Tests plug in a fake AI (the real network is never used in tests). */
export function __setPhotoReader(ask: Ask | null): void {
  override = ask;
}

const askAi: Ask = async (q) => {
  const ask = (maxTokens: number) => askOpenRouter({
    apiKey: process.env.OPENROUTER_API_KEY!.trim(),
    model: process.env.OPENROUTER_MODEL?.trim() || DEFAULT_OPENROUTER_MODEL,
    messages: buildReaderMessages(q),
    maxTokens,
    timeoutMs: 120_000,
    title: "Practice site question typing",
    effort: "low", // copying needs little thinking, and thinking uses up the same maxTokens
  });
  // OpenRouter wants credit for the LONGEST answer allowed, not for the real one. With little credit left, ask for a shorter one.
  const first = await ask(8_000).catch((err: { status?: unknown }) => {
    if (err?.status !== 402) throw err;
    return ask(3_000);
  });
  if (!first.cut) return first;
  // Cut off: once more with more room. If that is not possible, the first answer stays (and is reported as cut off).
  const second = await ask(16_000).catch(() => null);
  if (!second) return first;
  const usage = { inputTokens: first.usage.inputTokens + second.usage.inputTokens, outputTokens: first.usage.outputTokens + second.usage.outputTokens };
  return { ...second, usage };
};

/** Let the AI type ONE photo question and keep the result as a draft. */
export async function readPhoto(questionId: number): Promise<ReadOutcome> {
  if (!override && !openRouterConfigured()) return { result: "stop", message: "The AI is not set up (OPENROUTER_API_KEY)." };
  // Photos may use only the first half of the daily AI limit, so the students' tests can always still be marked.
  const cap = env.aiDailyTokenCap;
  if (cap !== null && (await tokensUsedToday()) >= cap / 2) {
    return { result: "stop", message: "Half of today's AI limit is used. The rest is kept for marking tests. Go on tomorrow." };
  }

  const rows = await query<{ type: string; text: string; maxMarks: number; image: Uint8Array | null; imageType: string | null; points: string[] | null; schemeImage: Uint8Array | null; schemeType: string | null }>(
    `SELECT q.type, q.text, q.max_marks AS "maxMarks", i.data AS image, i.content_type AS "imageType", m.points, m.image AS "schemeImage", m.image_type AS "schemeType"
       FROM photo_questions p
       JOIN questions q ON q.id = p.id
       LEFT JOIN question_images i ON i.question_id = q.id
       LEFT JOIN mark_schemes m ON m.question_id = q.id
      WHERE q.id = $1`,
    [questionId],
  );
  const r = rows[0];
  if (!r) return { result: "gone" };
  if (!r.image) return saveProblem(questionId, "The photo is not stored on this website.");
  if (r.type !== "pic_mcq" && !r.schemeImage && !r.points?.length) return saveProblem(questionId, "This question has no marking scheme.");
  const question: PhotoQuestion = {
    type: r.type, text: r.text, maxMarks: r.maxMarks, image: Buffer.from(r.image), imageType: r.imageType ?? "image/png",
    points: r.points, schemeImage: r.schemeImage ? Buffer.from(r.schemeImage) : null, schemeType: r.schemeType ?? "image/png",
  };

  let reply: Awaited<ReturnType<Ask>>;
  try {
    reply = await (override ?? askAi)(question);
  } catch (err) {
    const { status, reason, passing } = err as { status?: unknown; reason?: string; passing?: boolean };
    const says = reason ? ` OpenRouter says: "${reason}"` : "";
    if (status === 401) return { result: "stop", message: `OpenRouter does not know the key. Check OPENROUTER_API_KEY in Railway.${says}` };
    if (passing) return { result: "busy", message: `OpenRouter wants fewer photos at the same time.${says}` };
    if (status === 402) return { result: "stop", message: `There is not enough OpenRouter credit (or the key has reached its own limit). Add credit, then go on.${says}` };
    // Not about this one photo but about the set-up: going on would fail for every photo.
    if (status === 403 || status === 404 || (status === 400 && /model|endpoint|provider|key|policy|location|region/i.test(reason ?? ""))) {
      return { result: "stop", message: `The AI service refused (${status}). Check the model name in OPENROUTER_MODEL.${says}` };
    }
    if (status === 400 || status === 413) return saveProblem(questionId, `The AI service did not accept this photo.${says}`);
    return { result: "busy", message: `The AI service is busy or cannot be reached.${says}` };
  }
  await addUsage(reply.usage).catch(() => undefined);

  try {
    if (reply.text === null) return saveProblem(questionId, reply.cut ? CUT_OFF : "The AI sent no text.");
    const read = await readReply(question, parseJsonReply(reply.text));
    if (!read.ok) return saveProblem(questionId, read.reason);
    const d = read.draft;
    await saveDraft([questionId, d.text, toJson(d.points), toJson(d.options), toJson(d.boxes), d.diagram, toJson(d.warnings), null]);
    return { result: "typed" };
  } catch (err) {
    if (err instanceof InvalidAiOutputError) return saveProblem(questionId, reply.cut ? CUT_OFF : "The AI's answer could not be used.");
    // Anything else that goes wrong with this one photo must not stop the others. (No database = this fails too, and the page waits.)
    console.error(`[photos] question ${questionId}: ${(err as Error)?.message}`);
    return saveProblem(questionId, "The AI's answer could not be saved.");
  }
}

const CUT_OFF = "The AI's answer was too long and was cut off.";
const toJson = (v: unknown) => (v === null ? null : JSON.stringify(v));

async function saveDraft(values: unknown[]): Promise<void> {
  await query(
    `INSERT INTO question_drafts (question_id, text, points, options, boxes, diagram, warnings, problem)
     VALUES ($1, $2, $3::jsonb, $4::jsonb, $5::jsonb, $6::bytea, $7::jsonb, $8)
     ON CONFLICT (question_id) DO UPDATE
        SET text = EXCLUDED.text, points = EXCLUDED.points, options = EXCLUDED.options, boxes = EXCLUDED.boxes, diagram = EXCLUDED.diagram,
            warnings = EXCLUDED.warnings, problem = EXCLUDED.problem, read_at = now()`,
    values,
  );
}

async function saveProblem(questionId: number, reason: string): Promise<ReadOutcome> {
  const short = reason.replaceAll("\u0000", "").slice(0, 500);
  await saveDraft([questionId, null, null, null, null, null, "[]", short]);
  return { result: "problem", reason: short };
}

// --- the lists on the screen -------------------------------------------------------------------

export type DraftCounts = { unread: number[]; waiting: number; problems: number };

/** For one subject: the photos the AI has not read yet (their ids), how many drafts wait, how many could not be typed. */
export async function countDrafts(subjectId: number): Promise<DraftCounts> {
  const rows = await query<{ id: number; state: "unread" | "waiting" | "problem" }>(
    `SELECT q.id, CASE WHEN d.question_id IS NULL THEN 'unread' WHEN d.problem IS NULL THEN 'waiting' ELSE 'problem' END AS state
       FROM photo_questions p
       JOIN questions q ON q.id = p.id
       JOIN topics t ON t.id = q.topic_id
       LEFT JOIN question_drafts d ON d.question_id = q.id
      WHERE t.subject_id = $1
      ORDER BY lower(t.name), q.level, q.id`,
    [subjectId],
  );
  return {
    unread: rows.filter((r) => r.state === "unread").map((r) => r.id),
    waiting: rows.filter((r) => r.state === "waiting").length,
    problems: rows.filter((r) => r.state === "problem").length,
  };
}

export const DRAFTS_PER_PAGE = 10;
export const PROBLEMS_SHOWN = 100;

export type Draft = {
  id: number; stamp: string; type: string; topic: string; level: string; maxMarks: number; imageUrl: string;
  text: string; points: string[] | null; options: string[] | null; warnings: string[];
  correct: number | null; // multiple choice: the right choice (0 = A)
  hasScheme: boolean; // there is an official scheme picture
  diagram: Uint8Array | null;
};

/** The oldest drafts of a subject, ready to compare with their photos. `stamp` names this exact reading. */
export async function listDrafts(subjectId: number): Promise<Draft[]> {
  return query<Draft>(
    `SELECT q.id, (extract(epoch FROM d.read_at) * 1000000)::bigint::text AS stamp, q.type, t.name AS topic, q.level, q.max_marks AS "maxMarks", q.image_url AS "imageUrl",
            d.text, d.points, d.options, d.warnings, d.diagram, m.correct_option AS correct, (m.image IS NOT NULL) AS "hasScheme"
       FROM photo_questions p
       JOIN questions q ON q.id = p.id
       JOIN topics t ON t.id = q.topic_id
       JOIN question_drafts d ON d.question_id = q.id
       LEFT JOIN mark_schemes m ON m.question_id = q.id
      WHERE t.subject_id = $1 AND d.problem IS NULL
      ORDER BY lower(t.name), q.level, q.id
      LIMIT $2`,
    [subjectId, DRAFTS_PER_PAGE],
  );
}

export type Problem = { id: number; topic: string; source: string; imageUrl: string; problem: string };

export async function listProblems(subjectId: number): Promise<Problem[]> {
  return query<Problem>(
    `SELECT q.id, t.name AS topic, split_part(q.text, E'\\n', 1) AS source, q.image_url AS "imageUrl", d.problem
       FROM photo_questions p
       JOIN questions q ON q.id = p.id
       JOIN topics t ON t.id = q.topic_id
       JOIN question_drafts d ON d.question_id = q.id
      WHERE t.subject_id = $1 AND d.problem IS NOT NULL
      ORDER BY lower(t.name), q.level, q.id
      LIMIT $2`,
    [subjectId, PROBLEMS_SHOWN],
  );
}

// --- what the Hakimov decides --------------------------------------------------------------------

export type Pick = { id: number; stamp: string; edited: DraftContent };

/**
 * Use these drafts: each becomes a text question and its photo question is retired. All or nothing. `error` = nothing was changed.
 * A draft that was read again since the page was opened (another stamp) is refused, so nobody approves a text they did not see.
 */
export async function acceptDrafts(adminId: number, picks: Pick[]): Promise<{ done: number } | { error: string }> {
  return withTransaction(async (client) => {
    const ids = picks.map((p) => p.id);
    const { rows } = await client.query<{ id: number; stamp: string; type: string; photoText: string; maxMarks: number; diagram: Uint8Array | null }>(
      `SELECT q.id, (extract(epoch FROM d.read_at) * 1000000)::bigint::text AS stamp, q.type, q.text AS "photoText", q.max_marks AS "maxMarks", d.diagram
         FROM question_drafts d JOIN questions q ON q.id = d.question_id
        WHERE q.id = ANY($1::int[]) AND d.problem IS NULL AND q.id IN (SELECT id FROM photo_questions)
        ORDER BY q.id
          FOR UPDATE OF q, d`,
      [ids],
    );
    const byId = new Map(rows.map((r) => [r.id, r]));
    const twins = [];
    for (const pick of picks) {
      const draft = byId.get(pick.id);
      if (!draft || draft.stamp !== pick.stamp) return { error: "One of these questions has changed since you opened the page. Nothing was changed. Reload the page." };
      const content = pick.edited; // what stood on the Hakimov's screen, with their corrections
      const wrong = checkDraft({ type: draft.type, text: draft.photoText, maxMarks: draft.maxMarks }, content);
      if (wrong) return { error: `${draft.photoText.split("\n")[0]}: ${wrong} Nothing was changed.` };
      twins.push({ id: draft.id, ...content, picture: draft.diagram ? Buffer.from(draft.diagram) : null });
    }
    await saveTwins(client, adminId, twins);
    await client.query("DELETE FROM question_drafts WHERE question_id = ANY($1::int[])", [ids]);
    return { done: twins.length };
  });
}

const KEPT = "You kept the photo.";

/** Keep the photo: the AI's text is thrown away and this photo is not read again by itself. */
export async function keepPhoto(questionId: number): Promise<void> {
  await query(
    `UPDATE question_drafts SET text = NULL, points = NULL, options = NULL, boxes = NULL, diagram = NULL, warnings = '[]'::jsonb, problem = $2, read_at = now()
      WHERE question_id = $1`,
    [questionId, KEPT],
  );
}

/** Forget what the AI said about this photo, so it can be read again. The question itself is not touched. */
export async function forgetDraft(questionId: number): Promise<void> {
  await query("DELETE FROM question_drafts WHERE question_id = $1", [questionId]);
}

/** Forget every "could not be typed" of a subject, so the next run tries them again. Photos the Hakimov chose to keep stay as they are. */
export async function forgetProblems(subjectId: number): Promise<void> {
  await query(
    `DELETE FROM question_drafts d USING questions q, topics t
      WHERE q.id = d.question_id AND t.id = q.topic_id AND t.subject_id = $1 AND d.problem IS NOT NULL AND d.problem <> $2`,
    [subjectId, KEPT],
  );
}

/** The cut-out picture: a little bigger on every side, or gone. */
export async function changePicture(questionId: number, change: "bigger" | "remove"): Promise<void> {
  const rows = await query<{ boxes: Box[] | null; photo: Uint8Array }>(
    "SELECT d.boxes, i.data AS photo FROM question_drafts d JOIN question_images i ON i.question_id = d.question_id WHERE d.question_id = $1 AND d.problem IS NULL",
    [questionId],
  );
  if (!rows[0]?.boxes?.length) return;
  const boxes = change === "remove" ? [] : rows[0].boxes.map((b) => growBox(b));
  await query("UPDATE question_drafts SET boxes = $2::jsonb, diagram = $3::bytea, read_at = now() WHERE question_id = $1 AND problem IS NULL", [
    questionId,
    JSON.stringify(boxes),
    await cutDiagrams(Buffer.from(rows[0].photo), boxes),
  ]);
}
