// The QUESTION picture of a picture question (e.g. a Cambridge past-paper page).
// STUDENT CODE: reads only the question_images table, never the marking scheme (the official
// scheme picture lives with the scheme and is never reachable from here).
import { query } from "../db";

export async function getQuestionImage(questionId: number): Promise<{ data: Buffer; type: string } | null> {
  const rows = await query<{ data: Uint8Array; content_type: string }>(
    "SELECT data, content_type FROM question_images WHERE question_id = $1",
    [questionId],
  );
  return rows[0] ? { data: Buffer.from(rows[0].data), type: rows[0].content_type } : null;
}
