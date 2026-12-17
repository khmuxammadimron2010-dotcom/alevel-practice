// Avatars: the PURE, client-safe part (no database, no Node imports). The server part is lib/avatars.ts, which re-exports
// everything here, so server code can import all of it from "@/lib/avatars".
//
// WHO MAY SEE A PERSONAL PICTURE (pictureVersionFor, and the same rules again in app/api/avatars/user/[id]):
//  - the person themself: yes, if the switch for their role is on;
//  - the Main Admin or an approved teacher viewing anyone: yes, if the switch for the PERSON's role is on;
//  - a student viewing another student or a teacher: NEVER (they see the role logo);
//  - switch off: NEVER (the stored picture is kept, just not shown);
//  - the Main Admin may choose their own picture (no switch); only the Main Admin sees it, everyone else sees the school logo.
import type { SiteSettings } from "./site-settings";

export type AvatarRole = "student" | "teacher" | "admin";
export type AvatarSize = "sm" | "md" | "lg";
export const ROLE_ICON_KEYS = ["icon-1", "icon-2", "icon-3"] as const;
export const AVATAR_MAX_BYTES = 1024 * 1024; // 1 MB upload limit
export const AVATAR_PIXELS = 256;

export interface AvatarViewer {
  id: number;
  role: AvatarRole;
}
export interface AvatarPerson {
  id: number;
  role: AvatarRole;
  avatarVersion: number | string | null;
}

/** Is the "let people add their own picture" switch on for this role? (The admin never has one.) */
export function personalPicturesOn(role: AvatarRole, settings: Pick<SiteSettings, "personalPicturesStudents" | "personalPicturesTeachers">): boolean {
  if (role === "student") return settings.personalPicturesStudents === true;
  if (role === "teacher") return settings.personalPicturesTeachers === true;
  return true; // the Main Admin always may choose their own picture (no switch; only the admin themself ever sees it)
}

function versionNumber(v: number | string | null | undefined): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/**
 * The version to put in <Avatar pictureVersion>, or null when the viewer may not (or must not) see the picture.
 * Uses the settings it is given, so it costs no query.
 */
export function pictureVersionFor(viewer: AvatarViewer, person: AvatarPerson, settings: SiteSettings): number | null {
  const version = versionNumber(person.avatarVersion);
  if (version === null) return null;
  if (!personalPicturesOn(person.role, settings)) return null;
  if (viewer.id === person.id) return version;
  if (person.role === "admin") return null; // the Main Admin's own picture is visible to the Main Admin only
  if (viewer.role === "admin" || viewer.role === "teacher") return version;
  return null; // a student looking at somebody else
}

/** Everything <Avatar/> needs for one person, so page code stays a one-liner: <Avatar {...avatarPropsFor(viewer, person, settings)} /> */
export function avatarPropsFor(
  viewer: AvatarViewer,
  person: AvatarPerson & { name: string },
  settings: SiteSettings,
): { name: string; role: AvatarRole; userId: number; pictureVersion: number | null } {
  return { name: person.name, role: person.role, userId: person.id, pictureVersion: pictureVersionFor(viewer, person, settings) };
}
