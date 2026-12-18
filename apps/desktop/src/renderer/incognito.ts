/** What Incognito cannot change on a cloud model, and what to do about it. */
export const PROVIDER_KEEPS_NOTE = 'Your model provider still receives what you send and keeps it under its own rules. To avoid that, use a local model.';

/** `text` about Incognito, with the provider note where the chat runs on a cloud model. */
export function aboutIncognito(text: string, isCloudModel: boolean): string {
  return isCloudModel ? `${text} ${PROVIDER_KEEPS_NOTE}` : text;
}
