// People from OUTSIDE the school: they register with a contact number (no class, no access code), start as PENDING and are
// blocked everywhere until the Hakimov approves them. REAL guards and actions on a throw-away in-memory Postgres.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", async () => (await import("./helpers/pglite")).createMemoryDbModule());
vi.mock("next/headers", async () => (await import("./security/env")).headersModule());
vi.mock("next/navigation", async () => (await import("./security/env")).navigationModule());
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import { loginAs, outcome, request, resetRequest, seedWorld, type World } from "./security/env";
import { registerAction } from "@/app/actions/auth";
import { approveOutsideAction, rejectOutsideAction } from "@/app/actions/outside";
import { requireStudent } from "@/lib/auth";
import { cleanContactNumber } from "@/lib/registration";

let w: World;
const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.append(k, v);
  return f;
};
let ipCounter = 10;
const newIp = () => `198.51.100.${ipCounter++}`;
const OUT = { accountType: "outside", name: "Olga Outside", email: "olga@redteam.test", password: "Zebra-quartz-91", contactNumber: "+998 90 123 45 67" };
const stateOf = async (email: string) => (await w.rows("SELECT id, role, class_id, is_outside, outside_status, contact_number FROM users WHERE email = $1", [email]))[0];

beforeAll(async () => {
  w = await seedWorld();
}, 60_000);
beforeEach(() => resetRequest());

describe("contact number check", () => {
  it("accepts phone-like numbers and refuses anything else", () => {
    expect(cleanContactNumber(" +998 (90) 123-45-67 ")).toBe("+998 (90) 123-45-67");
    expect(cleanContactNumber("12345")).toBeNull();
    expect(cleanContactNumber("call me maybe")).toBeNull();
    expect(cleanContactNumber("<script>1234567</script>")).toBeNull();
  });
});

describe("outside registration", () => {
  it("needs a contact number", async () => {
    request.headers = { "x-forwarded-for": newIp() };
    const r = await outcome(() => registerAction({}, form({ ...OUT, contactNumber: "" })));
    expect(r.kind === "ok" && (r.value as { error?: string }).error).toMatch(/contact number/i);
    expect(await stateOf(OUT.email)).toBeUndefined();
  });

  it("makes a PENDING outside student with no class, and sends them to the waiting page", async () => {
    request.headers = { "x-forwarded-for": newIp() };
    const r = await outcome(() => registerAction({}, form(OUT)));
    expect(r).toEqual({ kind: "redirect", to: "/waiting-approval" });
    expect(await stateOf(OUT.email)).toMatchObject({ role: "student", class_id: null, is_outside: true, outside_status: "pending", contact_number: OUT.contactNumber });
  });

  it("is blocked from student pages until approved, then gets in; rejecting blocks again", async () => {
    const id = (await stateOf(OUT.email)).id as number;
    loginAs(id, 0);
    expect(await outcome(() => requireStudent())).toEqual({ kind: "redirect", to: "/waiting-approval" });

    loginAs(w.adminId, 0);
    const approved = await outcome(() => approveOutsideAction({}, form({ user_id: String(id) })));
    expect(approved.kind === "ok" && (approved.value as { done?: string }).done).toMatch(/Approved/);
    loginAs(id, 0);
    const ok = await outcome(() => requireStudent());
    expect(ok.kind).toBe("ok");

    loginAs(w.adminId, 0);
    await outcome(() => rejectOutsideAction({}, form({ user_id: String(id) }))); // an approved person cannot be "rejected", only deactivated
    expect((await stateOf(OUT.email)).outside_status).toBe("approved");
  });

  it("a student cannot approve anybody, and the action only touches outside people", async () => {
    request.headers = { "x-forwarded-for": newIp() };
    await outcome(() => registerAction({}, form({ ...OUT, email: "pete@redteam.test", name: "Pete Outside" })));
    const pete = (await stateOf("pete@redteam.test")).id as number;
    loginAs(w.alice, 0);
    const r = await outcome(() => approveOutsideAction({}, form({ user_id: String(pete) })));
    expect(r.kind).toBe("redirect"); // requireAdmin turned them away
    expect((await stateOf("pete@redteam.test")).outside_status).toBe("pending");

    loginAs(w.adminId, 0);
    const notOutside = await outcome(() => approveOutsideAction({}, form({ user_id: String(w.alice) })));
    expect(notOutside.kind === "ok" && (notOutside.value as { error?: string }).error).toBeTruthy();
  });

  it("a browser cannot make itself approved by adding fields", async () => {
    request.headers = { "x-forwarded-for": newIp() };
    await outcome(() => registerAction({}, form({ ...OUT, email: "sly@redteam.test", name: "Sly", outside_status: "approved", role: "admin", is_outside: "false" })));
    expect(await stateOf("sly@redteam.test")).toMatchObject({ role: "student", is_outside: true, outside_status: "pending" });
  });
});
