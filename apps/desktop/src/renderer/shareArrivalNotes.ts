import { onShareArrival, refreshShare, shareArrived } from './shareService.js';
import { useStore } from './store.js';
import { mergeText } from './textMerge.js';

const nameOf = (path: string) => path.split(/[\\/]/).pop() || path;

/** Says when someone's edit of a file you shared arrived in it (#4678), with Undo. */
export function startShareArrivalNotes(): () => void {
  return onShareArrival(({ path, read, written, aside }, here) => {
    if (!here) return;
    const { pushToast } = useStore.getState();
    if (aside) {
      pushToast('info', `Someone you shared “${nameOf(path)}” with changed the same lines as you. Your lines stay; their whole version is in “${nameOf(aside)}”.`);
      return;
    }
    if (read === written) return;
    pushToast('success', `“${nameOf(path)}” has an edit from someone you shared it with.`, { action: { label: 'Undo', run: () => void (async () => {
      // Taken back out of the file as it is now, so anything written since stays.
      const now = (await window.nekko.readFile(path)).content;
      const without = mergeText(written, now, read).text;
      await window.nekko.writeFile(path, without);
      shareArrived({ path, read: now, written: without }, true);
      await refreshShare(path);
    })().catch(() => pushToast('error', 'Could not undo that edit.')) } });
  });
}
