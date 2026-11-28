// Google's public signing keys (JWKS). They are fetched over https on first use, cached by `jose`, and refreshed when Google
// rotates them. This tiny file exists so tests can replace it with a local fake key pair: the real checks in oauth.ts still run.
import { createRemoteJWKSet } from "jose";

const GOOGLE_CERTS_URL = "https://www.googleapis.com/oauth2/v3/certs";

let keys: ReturnType<typeof createRemoteJWKSet> | undefined;

export function googleKeys() {
  return (keys ??= createRemoteJWKSet(new URL(GOOGLE_CERTS_URL), { timeoutDuration: 5000 }));
}
