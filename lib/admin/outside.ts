// People from OUTSIDE the school, from the Hakimov's side: who is waiting, approve / reject / deactivate.
// Only the Hakimov's page and actions call these (every action runs requireAdmin first). Never selects a password hash.
import { query } from "../db";

export type OutsideStatusValue = "pending" | "approved" | "rejected" | "deactivated";

export type OutsideRow = {
  id: number;
  name: string;
  email: string;
  contactNumber: string | null;
  status: OutsideStatusValue;
  createdAt: Date;
  changedAt: Date | null;
  usesGoogle: boolean;
};

/** Every outside person, newest first. */
export async function listOutsidePeople(): Promise<OutsideRow[]> {
  return query<OutsideRow>(
    `SELECT u.id, u.name, u.email, u.contact_number AS "contactNumber", u.outside_status AS status, u.created_at AS "createdAt",
            u.outside_status_changed_at AS "changedAt", (u.google_sub IS NOT NULL) AS "usesGoogle"
       FROM users u
      WHERE u.is_outside
      ORDER BY u.created_at DESC, u.id DESC`,
  );
}

/** The statuses a person may move to, and the statuses they must be in right now to move there. */
const ALLOWED_MOVES: Record<"approved" | "rejected" | "deactivated", OutsideStatusValue[]> = {
  approved: ["pending", "rejected", "deactivated"],
  rejected: ["pending"],
  deactivated: ["approved"],
};

/** Change an OUTSIDE person's status. Returns false when there is no such person or the move is not allowed from where they are. */
export async function setOutsideStatus(userId: number, to: "approved" | "rejected" | "deactivated", adminId: number): Promise<boolean> {
  const done = await query(
    `UPDATE users
        SET outside_status = $2, outside_status_changed_at = now(), outside_status_changed_by = $3
      WHERE id = $1 AND is_outside AND outside_status = ANY($4::text[])
      RETURNING id`,
    [userId, to, adminId, ALLOWED_MOVES[to]],
  );
  return done.length > 0;
}
