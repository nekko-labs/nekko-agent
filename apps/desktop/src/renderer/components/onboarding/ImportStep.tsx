import { useOnboardingT } from '../../onboardingMessages.js';
import { ImportChats } from '../ImportChatsSection.js';

/**
 * Setup's "Your old chats", shown only when a data export from another
 * assistant is found in Downloads (`chatExport.ts`). The same flow as
 * Settings > System > Import chats; Skip is in the footer.
 */
export function ImportStep({ file }: { file?: string | null }) {
  const t = useOnboardingT();
  return <div className="w-full">
    <h1 className="text-center text-2xl font-semibold tracking-tight">{t('importChats')}</h1>
    <p className="mt-2 text-center text-sm text-ink-soft">{file ? t('importFound', { file }) : t('importChatsLead')}</p>
    <div className="mx-auto mt-5 max-w-xl"><ImportChats /></div>
  </div>;
}
