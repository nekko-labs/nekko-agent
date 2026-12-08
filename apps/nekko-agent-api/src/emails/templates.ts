/**
 * Lifecycle email templates.
 *
 * Each template is a pure function: (data?, settings) -> { subject, text, html }.
 * No external resources are fetched; no images load remotely; no tracking pixels.
 * Colors are hard-coded hex values from docs/design-system.md because
 * email clients do not support CSS custom properties.
 *
 * Voice: plain-language benefits, no jargon, says what happened, what it
 * means for them, and the one action to take.
 */

import { describePaymentMethod } from "../billing-provider.js";
import { button, bool, DEFAULT_EMAIL_SETTINGS, esc, formatDate, formatMoney, htmlLayout, num, str, textLayout, type EmailSettings } from "./layout.js";

export interface EmailContent {
  subject: string;
  text: string;
  html: string;
}

type Data = Record<string, string | number | boolean | null> | undefined;

// ---------------------------------------------------------------------------
// account_created - welcome letter
// ---------------------------------------------------------------------------

/**
 * Welcome letter sent once on first sign-in.
 *
 * EDIT BEFORE LAUNCH: Philip will personalize this draft (Floop #4593).
 * Editable spots are marked with EDIT comments in the source.
 */
export function tplAccountCreated(data: Data, settings: EmailSettings = DEFAULT_EMAIL_SETTINGS): EmailContent {
  const accountUrl = `${settings.baseUrl}/account`;

  // EDIT: Philip - feel free to rewrite this in your own voice.
  // The three things to try, the opening line, and the sign-off are all editable.
  const subject = "Welcome to Nekko Agent";

  const bodyText = `Hi,

Welcome to Nekko Agent.

I'm Philip, the founder of Nekko Labs. I wanted to send a quick note to say hello and explain what you've just signed up for.

Nekko Agent is an AI assistant that runs on your computer. It can use AI models that run on your own machine, so your data stays there, or connect to online services when you want more power. Either way, you can see what it is working with.

With Nekko Cloud Pro, your chats and settings follow you to every device you sign in on, and Relay lets you reach your computers from anywhere. If you started a Pro trial, you have all of that now.

Three things worth trying first:

1. Ask it about your own work. Open a project folder and ask a question about it.
2. Try a different model. Switch between a model on your computer and an online one and see which suits you.
3. Hand it a task. Watch each step as it works, and stop it whenever you like.

If you have questions, reply to this email. It reaches a real person: me, or someone on our small team. We read everything.

You can also find help at nekkoagent.com/docs.

Philip
Founder, Nekko Labs`;

  // EDIT: Philip - same content as the text version above, feel free to rewrite.
  const bodyHtml = `
<p>Hi,</p>
<p>Welcome to Nekko Agent.</p>
<p>I'm Philip, the founder of Nekko Labs. I wanted to send a quick note to say hello and explain what you've just signed up for.</p>
<p>Nekko Agent is an AI assistant that runs on your computer. It can use AI models that run on your own machine, so your data stays there, or connect to online services when you want more power. Either way, you can see what it is working with.</p>
<p>With Nekko Cloud Pro, your chats and settings follow you to every device you sign in on, and Relay lets you reach your computers from anywhere. If you started a Pro trial, you have all of that now.</p>
<p style="font-weight:600;margin-bottom:4px">Three things worth trying first:</p>
<ol style="padding-left:20px;line-height:1.8">
  <li><strong>Ask it about your own work.</strong> Open a project folder and ask a question about it.</li>
  <li><strong>Try a different model.</strong> Switch between a model on your computer and an online one and see which suits you.</li>
  <li><strong>Hand it a task.</strong> Watch each step as it works, and stop it whenever you like.</li>
</ol>
<p>If you have questions, reply to this email. It reaches a real person: me, or someone on our small team. We read everything.</p>
<p>You can also find help at <a href="${esc(`${settings.baseUrl}/docs`)}" style="color:#5a2352">${esc(settings.baseUrl)}/docs</a>.</p>
${button("Go to your account", accountUrl)}
<p style="color:#52525e">Philip<br><span style="font-size:13px">Founder, Nekko Labs</span></p>`;

  return {
    subject,
    text: textLayout(bodyText, settings),
    html: htmlLayout(bodyHtml, settings),
  };
}

// ---------------------------------------------------------------------------
// trial_started
// ---------------------------------------------------------------------------

export function tplTrialStarted(data: Data, settings: EmailSettings = DEFAULT_EMAIL_SETTINGS): EmailContent {
  const endsAt = str(data, "trialEndsAt");
  const dateStr = endsAt ? ` until ${formatDate(endsAt)}` : "";
  const billingUrl = `${settings.baseUrl}/account/billing`;
  const hasMethod = bool(data, "hasPaymentMethod");
  const method = describePaymentMethod({ brand: str(data, "brand"), last4: str(data, "last4"), wallet: str(data, "wallet") });
  const bonusDays = num(data, "bonusDays");
  const onDate = endsAt ? ` on ${formatDate(endsAt)}` : "";
  // The with-method and without-method wording match the trial-ending notice in billing-notices.ts.
  const bonusNote = bonusDays > 0 ? ` and get ${bonusDays} extra days` : "";
  const endNote = hasMethod
    ? `${method} will be charged when the trial ends${onDate}. To cancel before then, go to ${billingUrl} and choose Cancel subscription. Your data stays and nothing is deleted. We email you before the trial ends.`
    : `Add a payment method before the trial ends${onDate} to keep Pro${bonusNote}. Without one your account moves to the Free plan${onDate}. Your data stays and nothing is deleted. We email you before the trial ends.`;

  const subject = "Your Nekko Pro trial has started";
  const bodyText = `Hi,

Your Nekko Pro trial is now active${dateStr}.

During the trial you have everything in Pro: your chats and settings on every device, Relay to reach your computers from anywhere, Nekko Cloud machines for your phone, and, once they ship, your Library on every device and sharing artifacts and designs by link.

${endNote}

${billingUrl}

Philip
Founder, Nekko Labs`;

  const bodyHtml = `
<p>Hi,</p>
<p>Your Nekko Pro trial is now active${esc(dateStr)}.</p>
<p>During the trial you have everything in Pro: your chats and settings on every device, Relay to reach your computers from anywhere, Nekko Cloud machines for your phone, and, once they ship, your Library on every device and sharing artifacts and designs by link.</p>
<p>${esc(endNote)}</p>
${button("Manage billing", billingUrl)}`;

  return {
    subject,
    text: textLayout(bodyText, settings),
    html: htmlLayout(bodyHtml, settings),
  };
}

// ---------------------------------------------------------------------------
// trial_ending (3 days left)
// ---------------------------------------------------------------------------

export function tplTrialEnding(data: Data, settings: EmailSettings = DEFAULT_EMAIL_SETTINGS): EmailContent {
  const endsAt = str(data, "trialEndsAt");
  const dateStr = endsAt ? formatDate(endsAt) : "soon";
  const hasCard = bool(data, "hasPaymentMethod");
  const bonusDays = num(data, "bonusDays");
  const billingUrl = `${settings.baseUrl}/account/billing`;

  // The reminder days are configuration (NEKKO_BILLING_NOTICE_SCHEDULE), so the subject reads the days left from the event.
  const daysLeft = num(data, "daysLeft");
  const subject = daysLeft >= 2
    ? `Your Nekko Pro trial ends in ${daysLeft} days`
    : daysLeft === 1 ? "Your Nekko Pro trial ends tomorrow" : "Your Nekko Pro trial is ending soon";

  if (hasCard) {
    // California ARL / best practice: state the first charge DATE, AMOUNT and how to cancel.
    const amountMinor = num(data, "amountMinor");
    const currency = str(data, "currency") || "usd";
    const amountStr = amountMinor > 0 ? formatMoney(amountMinor, currency) : "";
    const chargeDate = str(data, "firstChargeAt") || str(data, "trialEndsAt");
    const chargeDateStr = chargeDate ? formatDate(chargeDate) : dateStr;

    const method = describePaymentMethod({ brand: str(data, "brand"), last4: str(data, "last4"), wallet: str(data, "wallet") });
    const who = method === "your payment method" ? "Your card" : method;
    const chargeNote = amountStr
      ? `${who} will be charged ${amountStr} on ${chargeDateStr}.`
      : `Your first charge will occur on ${chargeDateStr}.`;

    const bodyText = `Hi,

Your Nekko Pro trial ends on ${dateStr}. ${chargeNote} Pro continues automatically after that.

To cancel before you are charged, go to ${billingUrl} and choose Cancel subscription. Cancel before then and you pay nothing.

Philip
Founder, Nekko Labs`;

    const bodyHtml = `
<p>Hi,</p>
<p>Your Nekko Pro trial ends on ${esc(dateStr)}. ${esc(chargeNote)} Pro continues automatically after that.</p>
<p>To cancel before you are charged, <a href="${esc(billingUrl)}" style="color:#5a2352">manage your subscription here</a>. Cancel before then and you pay nothing.</p>
${button("View billing", billingUrl)}`;

    return {
      subject,
      text: textLayout(bodyText, settings),
      html: htmlLayout(bodyHtml, settings),
    };
  }

  // No card yet: prompt to add one; mention early-card bonus only if present in data
  const bonusLine = bonusDays > 0
    ? `\n\nAdd your card before the trial ends and you'll get ${bonusDays} extra days of Pro free.`
    : "";

  const bodyText = `Hi,

Your Nekko Pro trial ends on ${dateStr}.

Add a payment method before then to keep Pro. Without one your account moves to the Free plan and your data is kept. Nothing is deleted.${bonusLine}

${billingUrl}

Philip
Founder, Nekko Labs`;

  const bonusHtml = bonusDays > 0
    ? `<p><strong>Add your card before the trial ends and you'll get ${esc(String(bonusDays))} extra days of Pro free.</strong></p>`
    : "";

  const bodyHtml = `
<p>Hi,</p>
<p>Your Nekko Pro trial ends on ${esc(dateStr)}.</p>
<p>Add a payment method before then to keep Pro. Without one your account moves to the Free plan and your data is kept. Nothing is deleted.</p>
${bonusHtml}
${button("Add a payment method", billingUrl)}`;

  return {
    subject,
    text: textLayout(bodyText, settings),
    html: htmlLayout(bodyHtml, settings),
  };
}

// ---------------------------------------------------------------------------
// trial_converted
// ---------------------------------------------------------------------------

export function tplTrialConverted(data: Data, settings: EmailSettings = DEFAULT_EMAIL_SETTINGS): EmailContent {
  const billingUrl = `${settings.baseUrl}/account/billing`;
  const subject = "You're on Nekko Pro";
  const bodyText = `Hi,

Your trial is over and your Pro subscription is now active. Your first payment has been processed.

You can view invoices and manage your plan at ${billingUrl}.

Philip
Founder, Nekko Labs`;

  const bodyHtml = `
<p>Hi,</p>
<p>Your trial is over and your Pro subscription is now active. Your first payment has been processed.</p>
<p>You can view invoices and manage your plan below.</p>
${button("Manage billing", billingUrl)}`;

  return {
    subject,
    text: textLayout(bodyText, settings),
    html: htmlLayout(bodyHtml, settings),
  };
}

// ---------------------------------------------------------------------------
// trial_expired (dropped to Free)
// ---------------------------------------------------------------------------

export function tplTrialExpired(data: Data, settings: EmailSettings = DEFAULT_EMAIL_SETTINGS): EmailContent {
  const billingUrl = `${settings.baseUrl}/account/billing`;
  const subject = "Your Nekko Pro trial has ended";
  const bodyText = `Hi,

Your Pro trial has ended and your account is now on the Free plan. All your data is kept and nothing was deleted.

You can upgrade to Pro at any time from your account page.

${billingUrl}

Philip
Founder, Nekko Labs`;

  const bodyHtml = `
<p>Hi,</p>
<p>Your Pro trial has ended and your account is now on the Free plan. All your data is kept and nothing was deleted.</p>
<p>You can upgrade to Pro at any time.</p>
${button("Upgrade to Pro", billingUrl)}`;

  return {
    subject,
    text: textLayout(bodyText, settings),
    html: htmlLayout(bodyHtml, settings),
  };
}

// ---------------------------------------------------------------------------
// payment_method_added
// ---------------------------------------------------------------------------

export function tplPaymentMethodAdded(data: Data, settings: EmailSettings = DEFAULT_EMAIL_SETTINGS): EmailContent {
  const brand = str(data, "brand");
  const last4 = str(data, "last4");
  const bonusDays = num(data, "bonusDaysGranted");
  const billingUrl = `${settings.baseUrl}/account/billing`;
  const cardDesc = brand && last4
    ? describePaymentMethod({ brand, last4, wallet: str(data, "wallet") })
    : "your card";
  const subject = "Payment method added";

  const bonusLine = bonusDays > 0
    ? `\n\nAs a thank-you for adding your card early, we've added ${bonusDays} extra days to your trial.`
    : "";

  const bodyText = `Hi,

We've added ${cardDesc} to your Nekko account.${bonusLine}

You can manage your payment methods at ${billingUrl}.

Philip
Founder, Nekko Labs`;

  const bonusHtml = bonusDays > 0
    ? `<p>As a thank-you for adding your card early, we've added ${esc(String(bonusDays))} extra days to your trial.</p>`
    : "";

  const bodyHtml = `
<p>Hi,</p>
<p>We've added ${esc(cardDesc)} to your Nekko account.</p>
${bonusHtml}
${button("Manage billing", billingUrl)}`;

  return {
    subject,
    text: textLayout(bodyText, settings),
    html: htmlLayout(bodyHtml, settings),
  };
}

// ---------------------------------------------------------------------------
// invoice_paid - receipt
// ---------------------------------------------------------------------------

export function tplInvoicePaid(data: Data, settings: EmailSettings = DEFAULT_EMAIL_SETTINGS): EmailContent {
  const invoiceId = str(data, "invoiceId");
  const invoiceNumber = str(data, "number") || invoiceId;
  const total = num(data, "total");
  const currency = str(data, "currency") || "USD";
  const totalStr = formatMoney(total, currency);
  const invoiceUrl = `${settings.baseUrl}/account/invoices${invoiceId ? `/${invoiceId}` : ""}`;
  const subject = `Receipt: ${totalStr} (${invoiceNumber || "Nekko Pro"})`;

  const bodyText = `Hi,

We received your payment of ${totalStr}. Here's your receipt.

Invoice: ${invoiceNumber || "N/A"}
Total: ${totalStr}

Download or view your invoice at ${invoiceUrl}.

Philip
Founder, Nekko Labs`;

  const bodyHtml = `
<p>Hi,</p>
<p>We received your payment of <strong>${esc(totalStr)}</strong>. Here's your receipt.</p>
<table style="width:100%;border-collapse:collapse;margin:16px 0;font-size:14px">
  <tr>
    <td style="padding:8px 0;color:#52525e;border-bottom:1px solid #e5dde8">Invoice</td>
    <td style="padding:8px 0;text-align:right;border-bottom:1px solid #e5dde8">${esc(invoiceNumber || "N/A")}</td>
  </tr>
  <tr>
    <td style="padding:8px 0;font-weight:600">Total</td>
    <td style="padding:8px 0;text-align:right;font-weight:600">${esc(totalStr)}</td>
  </tr>
</table>
${button("View invoice", invoiceUrl)}`;

  return {
    subject,
    text: textLayout(bodyText, settings),
    html: htmlLayout(bodyHtml, settings),
  };
}

// ---------------------------------------------------------------------------
// payment_failed
// ---------------------------------------------------------------------------

export function tplPaymentFailed(data: Data, settings: EmailSettings = DEFAULT_EMAIL_SETTINGS): EmailContent {
  const total = num(data, "total");
  const currency = str(data, "currency") || "USD";
  const totalStr = formatMoney(total, currency);
  const retryAt = str(data, "nextRetryAt");
  // After the last try nothing is tried again, so the email says what happens instead (same as the notice).
  const final = bool(data, "final");
  const retryStr = retryAt
    ? final ? ` If it is not fixed by ${formatDate(retryAt)}, your account moves to the Free plan.` : ` We will try again on ${formatDate(retryAt)}.`
    : "";
  const billingUrl = `${settings.baseUrl}/account/billing`;
  const subject = "Action needed: payment failed";

  const bodyText = `Hi,

We were unable to process your payment of ${totalStr}.${retryStr}

To keep your Pro subscription active, please update your payment method.

${billingUrl}

Philip
Founder, Nekko Labs`;

  const bodyHtml = `
<p>Hi,</p>
<p>We were unable to process your payment of <strong>${esc(totalStr)}</strong>.${esc(retryStr)}</p>
<p>To keep your Pro subscription active, please update your payment method.</p>
${button("Update payment method", billingUrl)}`;

  return {
    subject,
    text: textLayout(bodyText, settings),
    html: htmlLayout(bodyHtml, settings),
  };
}

// ---------------------------------------------------------------------------
// plan_changed
// ---------------------------------------------------------------------------

export function tplPlanChanged(data: Data, settings: EmailSettings = DEFAULT_EMAIL_SETTINGS): EmailContent {
  const fromPlan = str(data, "fromPlan");
  const toPlan = str(data, "toPlan");
  const effectiveAt = str(data, "effectiveAt");
  const effectiveStr = effectiveAt ? ` on ${formatDate(effectiveAt)}` : "";
  const billingUrl = `${settings.baseUrl}/account/billing`;
  const subject = "Your Nekko plan has changed";
  const planDesc = fromPlan && toPlan ? ` from ${fromPlan} to ${toPlan}` : "";

  const bodyText = `Hi,

Your Nekko plan has changed${planDesc}${effectiveStr}.

You can view your current plan and billing details at ${billingUrl}.

Philip
Founder, Nekko Labs`;

  const bodyHtml = `
<p>Hi,</p>
<p>Your Nekko plan has changed${esc(planDesc)}${esc(effectiveStr)}.</p>
<p>You can view your current plan and billing details below.</p>
${button("View billing", billingUrl)}`;

  return {
    subject,
    text: textLayout(bodyText, settings),
    html: htmlLayout(bodyHtml, settings),
  };
}

// ---------------------------------------------------------------------------
// subscription_canceled
// ---------------------------------------------------------------------------

export function tplSubscriptionCanceled(data: Data, settings: EmailSettings = DEFAULT_EMAIL_SETTINGS): EmailContent {
  const endsAt = str(data, "endsAt");
  const accessStr = endsAt ? ` You have Pro access until ${formatDate(endsAt)}.` : "";
  const billingUrl = `${settings.baseUrl}/account/billing`;
  const subject = "Your Nekko Pro subscription is canceled";

  const bodyText = `Hi,

Your Nekko Pro subscription has been canceled.${accessStr}

After that, your account moves to Free. All your data stays. You can resume Pro at any time from your account page.

${billingUrl}

Philip
Founder, Nekko Labs`;

  const bodyHtml = `
<p>Hi,</p>
<p>Your Nekko Pro subscription has been canceled.${esc(accessStr)}</p>
<p>After that, your account moves to Free. All your data stays. You can resume Pro at any time.</p>
${button("Resume Pro", billingUrl)}`;

  return {
    subject,
    text: textLayout(bodyText, settings),
    html: htmlLayout(bodyHtml, settings),
  };
}

// ---------------------------------------------------------------------------
// subscription_resumed
// ---------------------------------------------------------------------------

export function tplSubscriptionResumed(data: Data, settings: EmailSettings = DEFAULT_EMAIL_SETTINGS): EmailContent {
  const billingUrl = `${settings.baseUrl}/account/billing`;
  const subject = "Your Nekko Pro subscription is back on";

  const bodyText = `Hi,

Your Nekko Pro subscription has been resumed. Pro features are active again.

${billingUrl}

Philip
Founder, Nekko Labs`;

  const bodyHtml = `
<p>Hi,</p>
<p>Your Nekko Pro subscription has been resumed. Pro features are active again.</p>
${button("View billing", billingUrl)}`;

  return {
    subject,
    text: textLayout(bodyText, settings),
    html: htmlLayout(bodyHtml, settings),
  };
}

// ---------------------------------------------------------------------------
// account_closing (grace period before deletion)
// ---------------------------------------------------------------------------

export function tplAccountClosing(data: Data, settings: EmailSettings = DEFAULT_EMAIL_SETTINGS): EmailContent {
  const deleteAt = str(data, "deleteAt");
  const dateStr = deleteAt ? formatDate(deleteAt) : "in 14 days";
  const signinUrl = settings.baseUrl;
  const subject = "Your Nekko account is scheduled for deletion";

  const bodyText = `Hi,

Your Nekko account is set to be deleted on ${dateStr}.

If this was a mistake, sign in before that date and your account will be restored automatically.

${signinUrl}

If you want to delete immediately, go to Settings > Account > Delete account in the app.

Philip
Founder, Nekko Labs`;

  const bodyHtml = `
<p>Hi,</p>
<p>Your Nekko account is set to be deleted on <strong>${esc(dateStr)}</strong>.</p>
<p>If this was a mistake, sign in before that date and your account will be restored automatically.</p>
${button("Sign in to cancel deletion", signinUrl)}
<p style="color:#52525e;font-size:13px">If you want to delete immediately, go to Settings &gt; Account &gt; Delete account in the app.</p>`;

  return {
    subject,
    text: textLayout(bodyText, settings),
    html: htmlLayout(bodyHtml, settings),
  };
}

// ---------------------------------------------------------------------------
// account_reopened (deletion canceled by signing in)
// ---------------------------------------------------------------------------

export function tplAccountReopened(data: Data, settings: EmailSettings = DEFAULT_EMAIL_SETTINGS): EmailContent {
  const accountUrl = `${settings.baseUrl}/account`;
  const subject = "Your Nekko account has been restored";

  const bodyText = `Hi,

Your Nekko account has been restored. Everything is as you left it.

If you didn't intend to cancel the deletion, you can delete your account from Settings > Account in the app.

${accountUrl}

Philip
Founder, Nekko Labs`;

  const bodyHtml = `
<p>Hi,</p>
<p>Your Nekko account has been restored. Everything is as you left it.</p>
<p style="color:#52525e;font-size:13px">If you didn't intend to cancel the deletion, you can delete your account from Settings &gt; Account in the app.</p>
${button("Go to your account", accountUrl)}`;

  return {
    subject,
    text: textLayout(bodyText, settings),
    html: htmlLayout(bodyHtml, settings),
  };
}

// ---------------------------------------------------------------------------
// account_deleted (confirmation; sent before suppression is applied)
// ---------------------------------------------------------------------------

export function tplAccountDeleted(data: Data, settings: EmailSettings = DEFAULT_EMAIL_SETTINGS): EmailContent {
  const subject = "Your Nekko account has been deleted";

  const bodyText = `Hi,

Your Nekko account has been deleted. We won't send any more email to this address.

For legal and tax purposes, your invoice records are kept for the period required by law. You can request a copy by emailing hello@nekkoagent.com.

If you deleted by mistake, create a new account at ${settings.baseUrl} with the same email.

Philip
Founder, Nekko Labs`;

  const bodyHtml = `
<p>Hi,</p>
<p>Your Nekko account has been deleted. We won't send any more email to this address.</p>
<p style="color:#52525e;font-size:13px">For legal and tax purposes, your invoice records are kept for the period required by law. You can request a copy by emailing <a href="mailto:hello@nekkoagent.com" style="color:#52525e">hello@nekkoagent.com</a>.</p>
<p style="color:#52525e;font-size:13px">If you deleted by mistake, create a new account at <a href="${esc(settings.baseUrl)}" style="color:#52525e">${esc(settings.baseUrl)}</a> with the same email.</p>`;

  return {
    subject,
    text: textLayout(bodyText, settings),
    html: htmlLayout(bodyHtml, settings),
  };
}

// ---------------------------------------------------------------------------
// renewal_reminder - 30 days before annual renewal (California ARL requires 15-60 days)
// ---------------------------------------------------------------------------

export function tplRenewalReminder(data: Data, settings: EmailSettings = DEFAULT_EMAIL_SETTINGS): EmailContent {
  const renewalAt = str(data, "renewalAt");
  const amountMinor = num(data, "amountMinor");
  const currency = str(data, "currency") || "usd";
  const dateStr = renewalAt ? formatDate(renewalAt) : "the renewal date";
  const amountStr = amountMinor > 0 ? formatMoney(amountMinor, currency) : "";
  const billingUrl = `${settings.baseUrl}/account/billing`;

  const subject = "Your Nekko Pro annual plan renews soon";

  const chargeNote = amountStr
    ? `Your card will be charged ${amountStr} on ${dateStr}.`
    : `Your plan renews on ${dateStr}.`;

  const bodyText = `Hi,

Your Nekko Pro annual subscription renews on ${dateStr}. ${amountStr ? `The charge will be ${amountStr}.` : ""}

Nothing to do if you want to continue. To cancel before you are charged, go to ${billingUrl} and choose Cancel subscription.

Philip
Founder, Nekko Labs`;

  const bodyHtml = `
<p>Hi,</p>
<p>Your Nekko Pro annual subscription renews on ${esc(dateStr)}. ${amountStr ? `The charge will be ${esc(amountStr)}.` : ""}</p>
<p>Nothing to do if you want to continue. To cancel before you are charged, <a href="${esc(billingUrl)}" style="color:#5a2352">manage your subscription here</a>.</p>
${button("View billing", billingUrl)}
<p style="color:#52525e;font-size:13px">This renewal reminder is sent before your annual charge, as required by law. ${esc(chargeNote)}</p>`;

  return {
    subject,
    text: textLayout(bodyText, settings),
    html: htmlLayout(bodyHtml, settings),
  };
}

// ---------------------------------------------------------------------------
// contract_withdrawn - statutory withdrawal acknowledgement (Directive (EU) 2023/2673)
// ---------------------------------------------------------------------------

export function tplContractWithdrawn(data: Data, settings: EmailSettings = DEFAULT_EMAIL_SETTINGS): EmailContent {
  const withdrawnAt = str(data, "withdrawnAt");
  const refundMinor = num(data, "refundMinor");
  const currency = str(data, "currency") || "usd";
  const dateStr = withdrawnAt ? formatDate(withdrawnAt) : new Date().toLocaleDateString();
  const billingUrl = `${settings.baseUrl}/account/billing`;
  const subject = "Your withdrawal from contract is confirmed";

  const refundLine = refundMinor > 0
    ? `\n\nA refund of ${formatMoney(refundMinor, currency)} will be processed to your original payment method. Please allow 5-10 business days for it to appear.`
    : "";

  const bodyText = `Hi,

We have received and confirmed your withdrawal from your Nekko Cloud Pro subscription contract.

Withdrawal confirmed: ${dateStr}
Your subscription has been cancelled immediately and you will not be charged again.${refundLine}

This email is your durable acknowledgement of the withdrawal as required by Directive (EU) 2023/2673.

If you change your mind, you can start a new subscription at ${billingUrl}.

Philip
Founder, Nekko Labs`;

  const refundHtml = refundMinor > 0
    ? `<p>A refund of <strong>${esc(formatMoney(refundMinor, currency))}</strong> will be processed to your original payment method. Please allow 5-10 business days.</p>`
    : "";

  const bodyHtml = `
<p>Hi,</p>
<p>We have received and confirmed your withdrawal from your Nekko Cloud Pro subscription contract.</p>
<table style="width:100%;border-collapse:collapse;margin:16px 0;font-size:14px">
  <tr>
    <td style="padding:8px 0;color:#52525e;border-bottom:1px solid #e5dde8">Withdrawal confirmed</td>
    <td style="padding:8px 0;text-align:right;border-bottom:1px solid #e5dde8">${esc(dateStr)}</td>
  </tr>
  <tr>
    <td style="padding:8px 0;color:#52525e">Subscription status</td>
    <td style="padding:8px 0;text-align:right">Cancelled immediately</td>
  </tr>
</table>
${refundHtml}
<p style="font-size:13px;color:#52525e">This email is your durable acknowledgement of the withdrawal as required by Directive (EU) 2023/2673. Keep it for your records.</p>
${button("Go to your account", billingUrl)}`;

  return {
    subject,
    text: textLayout(bodyText, settings),
    html: htmlLayout(bodyHtml, settings),
  };
}

// ---------------------------------------------------------------------------
// Dispatch table: maps LifecycleEventKind to its template function
// ---------------------------------------------------------------------------

import type { LifecycleEventKind } from "../lifecycle-events.js";

export type TemplateFn = (data: Data, settings?: EmailSettings) => EmailContent;

// ---------------------------------------------------------------------------
// subscription_ended
// ---------------------------------------------------------------------------

export function tplSubscriptionEnded(data: Data, settings: EmailSettings = DEFAULT_EMAIL_SETTINGS): EmailContent {
  const forPayment = str(data, "reason") === "payment_failed";
  const billingUrl = `${settings.baseUrl}/account/billing`;
  const subject = "Your Nekko Pro subscription has ended";
  const why = forPayment
    ? "We could not take your payment after several tries, so your Nekko Pro subscription has ended."
    : "Your Nekko Pro subscription has ended, as you asked.";
  const rest = "Your account is now on the Free plan. All your data stays. You can start Pro again from your account page.";

  const bodyText = `Hi,

${why}

${rest}

${billingUrl}

Philip
Founder, Nekko Labs`;

  const bodyHtml = `
<p>Hi,</p>
<p>${esc(why)}</p>
<p>${esc(rest)}</p>
${button("View your account", billingUrl)}`;

  return {
    subject,
    text: textLayout(bodyText, settings),
    html: htmlLayout(bodyHtml, settings),
  };
}

export const TEMPLATES: Record<LifecycleEventKind, TemplateFn> = {
  account_created: tplAccountCreated,
  trial_started: tplTrialStarted,
  trial_ending: tplTrialEnding,
  trial_converted: tplTrialConverted,
  trial_expired: tplTrialExpired,
  payment_method_added: tplPaymentMethodAdded,
  invoice_paid: tplInvoicePaid,
  payment_failed: tplPaymentFailed,
  plan_changed: tplPlanChanged,
  subscription_canceled: tplSubscriptionCanceled,
  subscription_resumed: tplSubscriptionResumed,
  renewal_reminder: tplRenewalReminder,
  subscription_ended: tplSubscriptionEnded,
  contract_withdrawn: tplContractWithdrawn,
  account_closing: tplAccountClosing,
  account_reopened: tplAccountReopened,
  account_deleted: tplAccountDeleted,
};
