// Avatars: the pure rules (lib/avatars-view.ts) and the new settings fields (lib/site-settings.ts clampSettings).
import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, clampSettings, type SiteSettings } from "@/lib/site-settings";
import { avatarPropsFor, pictureVersionFor, personalPicturesOn, type AvatarPerson, type AvatarViewer } from "@/lib/avatars-view";

const on = (over: Partial<SiteSettings> = {}): SiteSettings => ({ ...DEFAULT_SETTINGS, personalPicturesStudents: true, personalPicturesTeachers: true, ...over });
const clamp = (raw: Record<string, unknown>) => clampSettings(raw as never).settings;

describe("clampSettings: avatar fields", () => {
  it("defaults: built-in icon 1, switches off, no images", () => {
    const s = clamp({});
    expect(s).toMatchObject({ studentLogo: "icon-1", teacherLogo: "icon-1", studentLogoImageId: null, teacherLogoImageId: null, personalPicturesStudents: false, personalPicturesTeachers: false });
  });
  it("unknown choices fall back to the default icon", () => {
    const bad = clamp({ studentLogo: "icon-9", teacherLogo: "<script>" });
    expect(bad.studentLogo).toBe("icon-1");
    expect(bad.teacherLogo).toBe("icon-1");
    expect(clamp({ studentLogo: "icon-3", teacherLogo: "icon-2" })).toMatchObject({ studentLogo: "icon-3", teacherLogo: "icon-2" });
  });
  it('"upload" needs a valid image id, otherwise the default icon (with a warning)', () => {
    const r = clampSettings({ studentLogo: "upload", studentLogoImageId: null } as never);
    expect(r.settings.studentLogo).toBe("icon-1");
    expect(r.warnings.join(" ")).toMatch(/student logo/);
    expect(clamp({ studentLogo: "upload", studentLogoImageId: -4 }).studentLogo).toBe("icon-1");
    expect(clamp({ teacherLogo: "upload", teacherLogoImageId: "abc" }).teacherLogo).toBe("icon-1");
    expect(clamp({ teacherLogo: "upload", teacherLogoImageId: 7 })).toMatchObject({ teacherLogo: "upload", teacherLogoImageId: 7 });
  });
  it("ids are positive integers or null", () => {
    expect(clamp({ studentLogoImageId: 1.5 }).studentLogoImageId).toBeNull();
    expect(clamp({ studentLogoImageId: "12" }).studentLogoImageId).toBe(12);
    expect(clamp({ studentLogoImageId: 0 }).studentLogoImageId).toBeNull();
  });
  it("switches are strict booleans (strings and numbers do not count)", () => {
    expect(clamp({ personalPicturesStudents: "true" }).personalPicturesStudents).toBe(false);
    expect(clamp({ personalPicturesStudents: 1 }).personalPicturesStudents).toBe(false);
    expect(clamp({ personalPicturesStudents: true, personalPicturesTeachers: true })).toMatchObject({ personalPicturesStudents: true, personalPicturesTeachers: true });
  });
});

describe("pictureVersionFor: who sees a personal picture", () => {
  const student = (id: number): AvatarViewer => ({ id, role: "student" });
  const teacher = (id: number): AvatarViewer => ({ id, role: "teacher" });
  const admin: AvatarViewer = { id: 1, role: "admin" };
  const person = (id: number, role: AvatarPerson["role"], v: AvatarPerson["avatarVersion"] = 1234): AvatarPerson => ({ id, role, avatarVersion: v });

  it("the person themself sees their own when the switch for their role is on", () => {
    expect(pictureVersionFor(student(5), person(5, "student"), on())).toBe(1234);
    expect(pictureVersionFor(teacher(6), person(6, "teacher"), on())).toBe(1234);
  });
  it("a teacher sees students' and teachers' pictures; the admin sees anyone's", () => {
    expect(pictureVersionFor(teacher(6), person(5, "student"), on())).toBe(1234);
    expect(pictureVersionFor(teacher(6), person(7, "teacher"), on())).toBe(1234);
    expect(pictureVersionFor(admin, person(5, "student"), on())).toBe(1234);
    expect(pictureVersionFor(admin, person(7, "teacher"), on())).toBe(1234);
  });
  it("a student never sees another student's or a teacher's", () => {
    expect(pictureVersionFor(student(5), person(8, "student"), on())).toBeNull();
    expect(pictureVersionFor(student(5), person(6, "teacher"), on())).toBeNull();
  });
  it("switch off for the person's role: nobody sees it, not even themself or the admin", () => {
    const off = on({ personalPicturesStudents: false });
    expect(pictureVersionFor(student(5), person(5, "student"), off)).toBeNull();
    expect(pictureVersionFor(admin, person(5, "student"), off)).toBeNull();
    expect(pictureVersionFor(teacher(6), person(5, "student"), off)).toBeNull();
    // the other role's switch does not matter
    expect(pictureVersionFor(admin, person(7, "teacher"), off)).toBe(1234);
    expect(pictureVersionFor(admin, person(7, "teacher"), on({ personalPicturesTeachers: false }))).toBeNull();
  });
  it("the admin may have a personal picture (no switch), visible only to the admin", () => {
    expect(pictureVersionFor(admin, person(1, "admin"), on())).toBe(1234);
    expect(pictureVersionFor(admin, person(1, "admin"), on({ personalPicturesStudents: false, personalPicturesTeachers: false }))).toBe(1234);
    expect(personalPicturesOn("admin", on())).toBe(true);
    expect(pictureVersionFor({ id: 7, role: "teacher" }, person(1, "admin"), on())).toBeNull();
    expect(pictureVersionFor({ id: 5, role: "student" }, person(1, "admin"), on())).toBeNull();
  });
  it("no picture (null / bad version) = null; a bigint string from pg works", () => {
    expect(pictureVersionFor(admin, person(5, "student", null), on())).toBeNull();
    expect(pictureVersionFor(admin, person(5, "student", "abc"), on())).toBeNull();
    expect(pictureVersionFor(admin, person(5, "student", "1700000000000"), on())).toBe(1700000000000);
  });
  it("avatarPropsFor is ready to spread into <Avatar/>", () => {
    expect(avatarPropsFor(admin, { id: 5, name: "Aziza", role: "student", avatarVersion: 99 }, on())).toEqual({ name: "Aziza", role: "student", userId: 5, pictureVersion: 99 });
    expect(avatarPropsFor(student(2), { id: 5, name: "Aziza", role: "student", avatarVersion: 99 }, on()).pictureVersion).toBeNull();
  });
});
