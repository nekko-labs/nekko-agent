/**
 * Startup is already a turn, even before a live reply or saved message exists.
 * A chat with no model yet still gets the regular new chat: the composer's model
 * chip says "Choose a model", so there is no separate model-picking welcome.
 */
export function chatWelcomeState({ loaded, messages, streaming, hasLive }: {
  /** A chat still being fetched has no messages yet, which is not the same as being empty. */
  loaded: boolean;
  messages: number;
  streaming: boolean;
  hasLive: boolean;
}): { welcome: boolean } {
  return { welcome: loaded && messages === 0 && !streaming && !hasLive };
}
