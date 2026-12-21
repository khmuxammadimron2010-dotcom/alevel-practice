import Link from "next/link";
import { StatusIcon } from "@/app/PublicArt";
import { verifyToken } from "@/lib/email-verification";
import { getClientIp } from "@/lib/auth";
import { LIMITS, consumeRateLimit } from "@/lib/rate-limit";

export const metadata = { title: "Confirm your email" };

// Public on purpose: the link in the email works on any device, even one where the teacher is not logged in.
// The token is long, random, single-use and expires after 24 hours (lib/email-verification.ts); tries are rate limited per IP.
export default async function VerifyEmailPage({ searchParams }: { searchParams: Promise<{ token?: string | string[] }> }) {
  const raw = (await searchParams).token;
  const token = typeof raw === "string" ? raw : "";
  const allowed = await consumeRateLimit(`verify:ip:${await getClientIp()}`, LIMITS.verifyLinksPerIp, 15 * 60);
  const ok = allowed && token !== "" && (await verifyToken(token));
  return (
    <div className="card narrow pub-solo">
      <StatusIcon kind={ok ? "hourglass" : "stop"} />
      {ok ? (
        <>
          <h1>Email confirmed</h1>
          <p className="pub-lead">Thank you. Your email address is confirmed. The school can now approve your account.</p>
        </>
      ) : (
        <>
          <h1>This link did not work</h1>
          <p className="pub-lead">The link is wrong, was already used, or is older than 24 hours. Log in and ask for a new email on the waiting page.</p>
        </>
      )}
      <p className="pub-actions"><Link href="/login" className="btn">Go to login</Link></p>
    </div>
  );
}
