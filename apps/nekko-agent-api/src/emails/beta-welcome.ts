import { unsubscribeHeaders, type ConfirmedSignup, type Mailer } from "../confirmations.js";
import type { Db } from "../db.js";
import { sendTransactional, type SendResult } from "./index.js";
import { action, ART, DOJO_URL, facts, nightEmail, para, signOff } from "./night.js";

export const BETA_WELCOME_SUBJECT = "You're in the Nekko Agent beta";

/** No name: the one on the signup form is whatever the person who filled it in typed. */
export function betaWelcome(betaNumber: number | null, unsubscribeUrl: string, address?: string): { html: string; text: string } {
  return nightEmail({
    preview: "Thank you so much for joining. We're really glad you're here.",
    art: ART.happy,
    title: "You're in the beta",
    body: [
      para("Hi there,"),
      para("I'm Philip, the founder of Nekko Labs. Thank you so much for joining the beta. We're really glad you're here."),
      ...(betaNumber ? [facts(["Nekko Agent beta", `No. ${String(betaNumber).padStart(4, "0")}`])] : []),
      para("You've joined us early. We're still building Nekko Agent, and we want to shape it together with the people who use it."),
      para("So if you have an idea, or there's something you wish Nekko could do, come and tell us in the Nekko Dojo, our community on Discord. You're just as welcome to drop in and say hi."),
      action("Join the Nekko Dojo", DOJO_URL),
      // No account link: new accounts are by invitation, and the invite is its own email.
      para("We'll email you when your spot is ready, with a link to create your account."),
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
    ...betaWelcome(signup.betaNumber, unsubscribe, process.env.NEKKO_POSTAL_ADDRESS),
    headers: unsubscribeHeaders(unsubscribe),
  });
}
