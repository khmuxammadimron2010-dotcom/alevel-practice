// Where Google sends the person back to after they chose an account (this exact address is set in the Google console).
// Everything is decided in lib/google/complete.ts; this file only reads the request, starts OUR session cookie on success,
// and redirects. A failure always redirects to the log-in or register page with a short code that the page turns into a
// friendly sentence.
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getClientIp, startSession } from "@/lib/auth";
import { STATE_COOKIE, completeGoogleSignIn } from "@/lib/google/complete";

export async function GET(request: Request): Promise<never> {
  const params = new URL(request.url).searchParams;
  const store = await cookies();
  const result = await completeGoogleSignIn({
    code: params.get("code"),
    state: params.get("state"),
    error: params.get("error"),
    stateCookie: store.get(STATE_COOKIE)?.value,
    ip: await getClientIp(),
  });
  store.set(STATE_COOKIE, "", { path: "/auth/google", maxAge: 0 }); // the short-lived cookie is used up
  if (result.session) await startSession(result.session.userId, result.session.version);
  redirect(result.to);
}
