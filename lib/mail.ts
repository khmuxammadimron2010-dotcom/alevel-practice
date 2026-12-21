// Sending email through Resend (https://resend.com), with plain fetch: no extra package. The key and the sender come from
// RESEND_API_KEY / MAIL_FROM (never written in code). Nothing here logs the key, the message or the address.
import { env } from "./env";

export type MailResult = { ok: true } | { ok: false; reason: string };

/** The fetch used to reach Resend; tests replace it so no real email is ever sent. */
let sender: typeof fetch = (...args) => fetch(...args);
export function __setMailFetchForTests(f: typeof fetch | null): void {
  sender = f ?? ((...args) => fetch(...args));
}

export async function sendMail(to: string, subject: string, text: string): Promise<MailResult> {
  const key = env.resendApiKey;
  const from = env.mailFrom;
  if (!key || !from) return { ok: false, reason: "not configured" };
  try {
    const res = await sender("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: [to], subject, text }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return { ok: false, reason: `mail service answered ${res.status}` };
    return { ok: true };
  } catch {
    return { ok: false, reason: "could not reach the mail service" };
  }
}
