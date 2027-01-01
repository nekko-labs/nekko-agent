import { useOnboardingT } from '../../onboardingMessages.js';
import { ImportChats } from '../ImportChatsSection.js';
import { SETUP_NEKKO_SIZE, SetupNekko } from './AboutYouSteps.js';

/**
 * Setup's "Your old chats": the same flow as Settings > System > Import chats.
 * Shown to everyone, and setup never looks for an export itself: listing
 * Downloads made macOS ask for that folder in the middle of setup. The person
 * picks the file in the system's own open dialog, which needs no permission.
 */
export function ImportStep() {
  const t = useOnboardingT();
  return <div className="w-full">
    <div className="flex justify-center"><SetupNekko size={SETUP_NEKKO_SIZE} /></div>
    <h1 className="mt-4 text-center text-2xl font-semibold tracking-tight">{t('importChats')}</h1>
    <p className="mx-auto mt-2 max-w-md text-center text-sm leading-relaxed text-ink-soft">{t('importChatsLead')}</p>
    <div className="mx-auto mt-5 max-w-xl"><ImportChats setup /></div>
  </div>;
}
