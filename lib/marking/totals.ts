// Adding up an attempt and marking it done. Used right away at Finish when everything was
// marked by code, and (phase 4) by the AI worker when the last long answer has been marked.
import type { PoolClient } from "pg";

/**
 * Total = sum of the answers' marks (an unmarked answer counts 0), maximum = sum of the
 * questions' max marks. Sets status 'done'. Call it INSIDE a transaction.
 */
export async function completeAttempt(client: PoolClient, attemptId: number): Promise<void> {
  await client.query(
    `UPDATE attempts a
        SET status = 'done', done_at = now(), total_mark = s.total, max_total = s.max
       FROM (SELECT coalesce(sum(ans.mark), 0)::int AS total, coalesce(sum(q.max_marks), 0)::int AS max
               FROM answers ans JOIN questions q ON q.id = ans.question_id
              WHERE ans.attempt_id = $1) s
      WHERE a.id = $1`,
    [attemptId],
  );
}
