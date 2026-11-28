// A FAKE Google for the tests: nothing here ever talks to the real Google.
//  - a throw-away RSA key pair; the "Google keys" the app trusts are the public half (lib/google/keys.ts is replaced by this),
//    so the REAL signature / issuer / audience / expiry checks in lib/google/oauth.ts run on tokens we sign here
//  - a second key pair for "a forged token signed by somebody else"
//  - signIdToken(): builds an ID token like Google's, with any claim changed or removed to attack the checks
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";

export const CLIENT_ID = "test-client-id.apps.googleusercontent.com";

const real = await generateKeyPair("RS256");
const forger = await generateKeyPair("RS256");
const publicJwk = { ...(await exportJWK(real.publicKey)), kid: "test-key-1", alg: "RS256", use: "sig" };
export const localKeys = createLocalJWKSet({ keys: [publicJwk] });

export type TokenOptions = {
  nonce: string;
  sub?: string;
  email?: string;
  email_verified?: unknown;
  name?: string;
  iss?: string;
  aud?: string;
  exp?: number; // seconds since 1970
  signedBy?: "google" | "forger";
  omit?: string[]; // claims to leave out
};

export async function signIdToken(o: TokenOptions): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const payload: Record<string, unknown> = {
    iss: o.iss ?? "https://accounts.google.com",
    aud: o.aud ?? CLIENT_ID,
    sub: o.sub ?? "google-sub-1",
    email: o.email ?? "person@example.com",
    email_verified: o.email_verified ?? true,
    name: o.name ?? "Google Person",
    nonce: o.nonce,
    iat: now - 10,
    exp: o.exp ?? now + 3600,
  };
  for (const claim of o.omit ?? []) delete payload[claim];
  return new SignJWT(payload).setProtectedHeader({ alg: "RS256", kid: "test-key-1" }).sign((o.signedBy === "forger" ? forger : real).privateKey);
}
