// Tests for the Origin check on the pack upload route (lib/origin-check.ts + the POST in the route).
// The pure helper is checked on its own; the route is checked with the auth and database code replaced by stubs,
// so no database is touched (pglite or otherwise).
import { describe, it, expect, vi, beforeEach } from "vitest";
import { isSameOrigin } from "@/lib/origin-check";

const calls: string[] = [];
vi.mock("@/lib/auth", () => ({ requireAdmin: async () => { calls.push("requireAdmin"); return { id: 1 }; } }));
vi.mock("@/lib/admin/subjects", () => ({ getSubject: async () => { calls.push("getSubject"); return null; } }));
vi.mock("@/lib/admin/topical-import", () => ({ importTopicalPack: async () => { calls.push("import"); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

describe("isSameOrigin (pure)", () => {
  it("allows a matching origin and host", () => {
    expect(isSameOrigin("http://localhost:3000", "localhost:3000")).toBe(true);
    expect(isSameOrigin("https://school.example", "school.example")).toBe(true);
  });
  it("refuses a different host or a different port", () => {
    expect(isSameOrigin("https://evil.example", "school.example")).toBe(false);
    expect(isSameOrigin("http://localhost:3001", "localhost:3000")).toBe(false);
    expect(isSameOrigin("https://school.example.evil.example", "school.example")).toBe(false);
    expect(isSameOrigin("https://evil.example", "localhost:3000")).toBe(false);
  });
  it("treats a missing port as the scheme's default port", () => {
    expect(isSameOrigin("https://school.example:443", "school.example")).toBe(false); // browsers never write the default port, so this is not a real Origin
    expect(isSameOrigin("https://school.example", "school.example:443")).toBe(true);
    expect(isSameOrigin("http://school.example", "school.example:80")).toBe(true);
    expect(isSameOrigin("https://school.example", "school.example:8443")).toBe(false);
  });
  it("does not compare the scheme with the Host (behind a proxy only the Host is visible)", () => {
    expect(isSameOrigin("http://school.example", "school.example")).toBe(true);
  });
  it("refuses malformed or odd origins", () => {
    for (const bad of ["null", "", "not a url", "https://", "ftp://school.example", "https://school.example/path", "https://user@school.example", "javascript:alert(1)"]) {
      expect(isSameOrigin(bad, "school.example"), bad).toBe(false);
    }
  });
  it("refuses when the Host is missing or malformed", () => {
    expect(isSameOrigin("https://school.example", null)).toBe(false);
    expect(isSameOrigin("https://school.example", undefined)).toBe(false);
    expect(isSameOrigin("https://school.example", "")).toBe(false);
    expect(isSameOrigin("https://school.example", "school.example/evil")).toBe(false);
  });
});

describe("pack upload route POST: Origin check", () => {
  // A request stand-in that records whether the body was read.
  function fakeRequest(headers: Record<string, string>) {
    const state = { bodyRead: false };
    const request = {
      headers: new Headers(headers),
      formData: async () => { state.bodyRead = true; const f = new FormData(); f.set("subject_id", "1"); return f; },
    } as unknown as Request;
    return { request, state };
  }
  beforeEach(() => { calls.length = 0; });

  it("a different Origin gets 403, after the admin check, with no body read and no database work", async () => {
    const { POST } = await import("@/app/admin/questions/import-pack/upload/route");
    const { request, state } = fakeRequest({ origin: "https://evil.example", host: "localhost:3000" });
    const response = await POST(request);
    expect(response.status).toBe(403);
    expect(state.bodyRead).toBe(false);
    expect(calls).toEqual(["requireAdmin"]);
  });

  it("a malformed Origin (\"null\") gets 403", async () => {
    const { POST } = await import("@/app/admin/questions/import-pack/upload/route");
    const { request, state } = fakeRequest({ origin: "null", host: "localhost:3000" });
    expect((await POST(request)).status).toBe(403);
    expect(state.bodyRead).toBe(false);
  });

  it("a matching Origin goes on to the normal handling", async () => {
    const { POST } = await import("@/app/admin/questions/import-pack/upload/route");
    const { request, state } = fakeRequest({ origin: "http://localhost:3000", host: "localhost:3000" });
    const response = await POST(request);
    expect(response.status).toBe(200);
    expect(state.bodyRead).toBe(true);
    expect(await response.json()).toEqual({ fatal: "Please choose a subject first." });
  });

  it("no Origin header behaves as before", async () => {
    const { POST } = await import("@/app/admin/questions/import-pack/upload/route");
    const { request, state } = fakeRequest({ host: "localhost:3000" });
    const response = await POST(request);
    expect(state.bodyRead).toBe(true);
    expect(await response.json()).toEqual({ fatal: "Please choose a subject first." });
  });

  it("behind a proxy, x-forwarded-host decides (like Next.js does for server actions)", async () => {
    const { POST } = await import("@/app/admin/questions/import-pack/upload/route");
    const ok = fakeRequest({ origin: "https://school.example", host: "internal:8080", "x-forwarded-host": "school.example" });
    expect((await POST(ok.request)).status).toBe(200);
    const bad = fakeRequest({ origin: "https://evil.example", host: "internal:8080", "x-forwarded-host": "school.example" });
    expect((await POST(bad.request)).status).toBe(403);
  });
});
