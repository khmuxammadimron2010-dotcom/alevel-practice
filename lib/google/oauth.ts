// "Continue with Google": the standard OAuth 2.0 authorization-code flow with state and PKCE, done on OUR server.
// Google only tells us WHO the person is (a verified email); the login itself is still our own signed session cookie.
//
// What is checked on the ID token (verifyIdToken): the signature (Google's public keys), the issuer, the audience (our own
// client id), the expiry, the nonce we sent, that the email is verified by Google, and (if set) the allowed email domains.
import crypto from "node:crypto";
import { jwtVerify } from "jose";
import { env } from "../env";
import { googleKeys } from "./keys";

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const ISSUERS = ["https://accounts.google.com", "accounts.google.com"];

/** Why a sign-in failed. The code (never free text from Google) goes into the redirect, and the pages map it to a friendly sentence. */
export type GoogleErrorCode =
  | "off" // Google sign-in is not set up on this site
  | "cancelled" // the person pressed Cancel / No thanks at Google
  | "state" // expired, reused or foreign sign-in link
  | "failed" // Google (or the network) did not answer properly
  | "invalid" // the ID token did not pass a check (signature, issuer, audience, expiry, nonce)
  | "unverified" // Google says the email address is not verified
  | "domain" // the email's domain is not on the allowed list
  | "admin" // Google never signs anyone into the Main Admin account
  | "mismatch" // this email belongs to an account linked to a DIFFERENT Google account
  | "noaccount" // login: nobody has registered with this email yet
  | "exists" // register: this email already has an account
  | "busy"; // too many attempts

export class GoogleSignInError extends Error {
  constructor(public code: GoogleErrorCode, message?: string) {
    super(message ?? code);
  }
}

export const GOOGLE_MESSAGES: Record<GoogleErrorCode, string> = {
  off: "Google sign-in is not available on this site. Please use your email and password.",
  cancelled: "You cancelled the Google sign-in. You can try again, or use your email and password.",
  state: "That Google sign-in link has expired or was already used. Please press “Continue with Google” again.",
  failed: "Google did not answer properly. Please try again in a moment.",
  invalid: "We could not confirm your Google sign-in. Please try again.",
  unverified: "Google says your email address is not verified, so we cannot use that account.",
  domain: "That Google account is not allowed here. Please use your school Google account.",
  admin: "The Main Admin account cannot sign in with Google. Please use your email and password.",
  mismatch: "That email address is linked to a different Google account. Please use your email and password.",
  noaccount: "No account uses that Google email yet. Please register first.",
  exists: "An account with that email already exists. Please log in instead.",
  busy: "Too many attempts. Please try again in a few minutes.",
};

/** The page's ?google=<code> value, only if it is one of OUR codes (so nothing from the URL is ever shown as text). */
export function googleMessageFor(code: string | undefined): string | null {
  return code && Object.prototype.hasOwnProperty.call(GOOGLE_MESSAGES, code) ? GOOGLE_MESSAGES[code as GoogleErrorCode] : null;
}

/** The address Google sends the person back to. It must be listed in the Google console exactly like this. */
export function redirectUri(): string {
  return `${env.appUrl}/auth/google/callback`;
}

const base64url = (buffer: Buffer) => buffer.toString("base64url");
export const randomToken = (bytes = 32) => base64url(crypto.randomBytes(bytes));
/** PKCE: the challenge Google gets is the SHA-256 of the secret verifier we keep. */
export const pkceChallenge = (verifier: string) => base64url(crypto.createHash("sha256").update(verifier).digest());

export function buildAuthUrl(input: { state: string; nonce: string; verifier: string }): string {
  const clientId = env.googleClientId;
  if (!env.googleEnabled || !clientId) throw new GoogleSignInError("off");
  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri(),
    response_type: "code",
    scope: "openid email profile",
    state: input.state,
    nonce: input.nonce,
    code_challenge: pkceChallenge(input.verifier),
    code_challenge_method: "S256",
    prompt: "select_account",
  });
  // A hint for the account chooser only; the allowed domains are enforced again on the server after Google answers.
  if (env.googleAllowedDomains.length === 1) params.set("hd", env.googleAllowedDomains[0]);
  return `${AUTH_URL}?${params.toString()}`;
}

/** Trade the one-time code for tokens (server to server, with our client secret and the PKCE verifier). Returns the ID token. */
export async function exchangeCodeForIdToken(code: string, verifier: string): Promise<string> {
  const clientId = env.googleClientId;
  const clientSecret = env.googleClientSecret;
  if (!env.googleEnabled || !clientId || !clientSecret) throw new GoogleSignInError("off");
  let response: Response;
  try {
    response = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri(),
        grant_type: "authorization_code",
        code_verifier: verifier,
      }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new GoogleSignInError("failed");
  }
  if (!response.ok) throw new GoogleSignInError("failed", `Google token endpoint answered ${response.status}`);
  const body = (await response.json().catch(() => null)) as { id_token?: unknown } | null;
  if (!body || typeof body.id_token !== "string" || body.id_token === "") throw new GoogleSignInError("failed");
  return body.id_token;
}

export type GoogleProfile = { sub: string; email: string; name: string };

/** Is this email's domain on the allowed list? An empty list allows any Google account. */
export function domainAllowed(email: string, allowed: string[]): boolean {
  if (allowed.length === 0) return true;
  const domain = email.slice(email.lastIndexOf("@") + 1).toLowerCase();
  return allowed.includes(domain);
}

/** Check the ID token completely and return who it is. Throws GoogleSignInError for anything that is not 100% right. */
export async function verifyIdToken(idToken: string, expectedNonce: string): Promise<GoogleProfile> {
  const clientId = env.googleClientId;
  if (!clientId) throw new GoogleSignInError("off");
  let claims: Record<string, unknown>;
  try {
    // Signature (RS256, Google's keys), issuer, audience = OUR client id, and expiry (with a few seconds of clock difference).
    // requiredClaims: jose only checks "exp" if the token HAS one, so a signed token that simply leaves it out would never
    // expire. Every claim we rely on must be present.
    const verified = await jwtVerify(idToken, googleKeys(), {
      issuer: ISSUERS,
      audience: clientId,
      algorithms: ["RS256"],
      clockTolerance: 10,
      requiredClaims: ["iss", "aud", "sub", "exp", "iat"],
    });
    claims = verified.payload as Record<string, unknown>;
  } catch {
    throw new GoogleSignInError("invalid");
  }
  if (typeof claims.nonce !== "string" || claims.nonce.length === 0 || !safeEqualText(claims.nonce, expectedNonce)) throw new GoogleSignInError("invalid");
  if (typeof claims.sub !== "string" || claims.sub === "" || claims.sub.length > 255) throw new GoogleSignInError("invalid");
  if (typeof claims.email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(claims.email) || claims.email.length > 200) throw new GoogleSignInError("invalid");
  // Google writes this as true; some older tokens wrote the text "true". Anything else (false, missing) is refused.
  if (claims.email_verified !== true && claims.email_verified !== "true") throw new GoogleSignInError("unverified");

  const email = claims.email.trim().toLowerCase();
  if (!domainAllowed(email, env.googleAllowedDomains)) throw new GoogleSignInError("domain");
  const name = typeof claims.name === "string" ? claims.name.trim().slice(0, 80) : "";
  return { sub: claims.sub, email, name: name || email.split("@")[0].slice(0, 80) };
}

function safeEqualText(a: string, b: string): boolean {
  const ha = crypto.createHash("sha256").update(a).digest();
  const hb = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}
