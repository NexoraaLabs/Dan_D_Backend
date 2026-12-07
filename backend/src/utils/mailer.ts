import { env } from "../config/env";

// Sends email through Resend (https://resend.com) when RESEND_API_KEY and
// RESEND_FROM are set. Without them, messages are only written to the server
// log so flows can still be tested locally via the log viewer.
export async function sendEmail(input: { to: string; subject: string; text: string }) {
  if (!env.resendApiKey || !env.resendFrom) {
    console.log(`[mailer] (no RESEND_API_KEY/RESEND_FROM) to=${input.to} subject="${input.subject}"\n${input.text}`);
    return;
  }

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.resendApiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: env.resendFrom,
        to: [input.to],
        subject: input.subject,
        text: input.text,
      }),
    });
    if (!res.ok) {
      console.error(`[mailer] Resend rejected email to=${input.to}: ${res.status} ${await res.text()}`);
    }
  } catch (err) {
    // Don't fail signup/reset because the email provider is down; the user can tap "Resend code".
    console.error(`[mailer] Resend request failed for to=${input.to}:`, err);
  }
}
