import { useOnboardingT } from '../../onboardingMessages.js';
import { ImportChats } from '../ImportChatsSection.js';

/** First-run setup, right after Providers (connected or skipped): bring chats in from another
 *  assistant's export (#2259, Q5). The same flow as Settings › System › Import chats. */
export function ImportStep() {
  const t = useOnboardingT();
  return <div className="w-full">
    <h1 className="text-center text-2xl font-semibold tracking-tight">{t('importChats')}</h1>
    <p className="mt-2 text-center text-sm text-ink-soft">{t('importChatsLead')}</p>
    <div className="mx-auto mt-5 max-w-xl"><ImportChats /></div>
  </div>;
}
