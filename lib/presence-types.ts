// Shapes shared by the presence code (server) and the teacher's live page (browser). Pure types and one constant: no imports.
export type PresenceStatus = "online" | "away" | "offline";

/** One student's card on the teacher's live page. Never holds an email, a password or anything about marks. */
export type LiveStudent = {
  id: number;
  name: string;
  className: string | null;
  status: PresenceStatus;
  lastSeenSecondsAgo: number | null; // null = not seen since the server started
  enteredAt: string | null; // ISO time this student came to the site (their current visit; the latest one when offline)
  lastOnlineAt: string | null; // ISO time they were last on the site (offline students)
  awayForSeconds: number; // how long they have been away right now (0 unless status = away)
  topic: string | null; // the test they have open, if any
  awayCount: number | null; // during that test: how many times they left the page
  pasteBlocks: number | null; // during that test: blocked paste / copy attempts
};

export const LIVE_REFRESH_MS = 2000; // the teacher's page asks again this often
