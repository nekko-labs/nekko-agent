import { unsubscribeHeaders, type ConfirmedSignup, type Mailer } from "../confirmations.js";
import type { Db } from "../db.js";
import { sendTransactional, type SendResult } from "./index.js";
import { action, ART, DOJO_URL, facts, nightEmail, para, signOff } from "./night.js";

export const BETA_WELCOME_SUBJECT = "You're in the Nekko Agent beta";

/** No name: the one on the signup form is whatever the person who filled it in typed. */
export function betaWelcome(joinedAt: Date, unsubscribeUrl: string, address?: string): { html: string; text: string } {
  return nightEmail({
    preview: "Thank you so much for joining. We're really glad to have you.",
    art: ART.happy,
    title: "You're in the beta",
    body: [
      para("Hi there,"),
      para("I'm Philip, the founder of Nekko Labs. Thank you so much for joining the beta. We're really glad to have you, and we're excited to see what we can build with you."),
      para("You'll be one of the first to hear about new features, and you'll have a voice in the community as we work on them."),
      facts(["Nekko Agent beta", `Joined ${joinedAt.toLocaleDateString("en-US", { month: "long", year: "numeric", timeZone: "UTC" })}`]),
      // No account link: new accounts are by invitation, and the invite is its own email.
      para("We'd love to meet you too, so come and say hi in the Nekko Dojo, our community on Discord."),
      action("Join the Nekko Dojo", DOJO_URL),
      para("We'll be in touch."),
      signOff("See you soon,", "Philip and the Nekko Agent team"),
    ],
    why: "You're getting this because you signed up for the Nekko Agent beta.",
    unsubscribe: { url: unsubscribeUrl },
    address,
  });
}

/** Welcomes someone who just confirmed a beta signup, once per signup. Throws when the send fails. */
export async function sendBetaWelcome(db: Db, mailer: Mailer | undefined, signup: ConfirmedSignup, publicUrl: string): Promise<SendResult | "other-list"> {
  if (signup.list !== "beta") return "other-list";
  const unsubscribe = `${publicUrl.replace(/\/$/, "")}/v1/signups/unsubscribe?token=${signup.unsubscribeToken}`;
  return sendTransactional(db, mailer, {
    to: signup.email,
    kind: "beta_welcome",
    key: signup.id,
    subject: BETA_WELCOME_SUBJECT,
    ...betaWelcome(new Date(), unsubscribe, process.env.NEKKO_POSTAL_ADDRESS),
    headers: unsubscribeHeaders(unsubscribe),
  });
}
