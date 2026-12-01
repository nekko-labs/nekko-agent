import { useStore } from '../../store.js';

/**
 * A removal that offers Undo instead of asking first (#2406, docs/design-system.md):
 * the item leaves the list at once and a toast offers Undo. The real removal runs only
 * when that toast leaves without Undo (it timed out, was closed or was pushed out), so
 * Undo just brings the item back. If the removal then fails, the item comes back too and
 * the error shows. Quitting the app before the toast leaves removes nothing.
 */
export function removeWithUndo({ message, hide, commit }: {
  message: string;
  /** Hide (true) or show again (false) the item in its list. */
  hide: (hidden: boolean) => void;
  /** The real removal. Throw, or return an error message, to keep the item. */
  commit: () => Promise<string | void>;
}): string {
  hide(true);
  const { pushToast } = useStore.getState();
  return pushToast('success', message, {
    action: { label: 'Undo', run: () => hide(false) },
    onEnd: (reason) => {
      if (reason === 'action') return;
      void commit().then(
        (problem) => {
          if (!problem) return;
          hide(false);
          useStore.getState().pushToast('error', problem);
        },
        (error) => {
          hide(false);
          useStore.getState().pushToast('error', error instanceof Error ? error.message : String(error));
        },
      );
    },
  });
}
