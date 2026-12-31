import { useStore, type View } from '../../store.js';
import { useFleet } from '../../fleet.js';
import { loadWallState, saveWallState, toWallSetting } from '../../commandWall.js';
import { dismissIntro, forgetIntro, introSeen } from '../PageIntro.js';
import { mediaIntroSeen, setMediaIntroSeen, type MediaAgentKind } from '../MediaAgentIntro.js';

/** One introduction that shows once: a page's guide, or a tool's first use. */
export interface FirstVisit {
  id: string;
  title: string;
  /** The page Replay opens. Without one the introduction waits for its tool, and `when` says which. */
  view?: View;
  when?: string;
  seen: () => boolean;
  setSeen: (seen: boolean) => void | Promise<void>;
}

const page = (id: string, title: string, view: View): FirstVisit => ({
  id, title, view,
  seen: () => introSeen(id),
  setSeen: (seen) => (seen ? dismissIntro(id) : forgetIntro(id)),
});

const media = (kind: MediaAgentKind, title: string): FirstVisit => ({
  id: kind, title, when: `Shows in the next ${title} chat you open.`,
  seen: () => mediaIntroSeen(kind),
  setSeen: (seen) => setMediaIntroSeen(kind, seen),
});

const storage = () => (typeof localStorage === 'undefined' ? undefined : localStorage);
/** Fleet keeps its own state per profile, read when its page or this one first needs it. */
const fleet = () => {
  useFleet.getState().load(useStore.getState().settings?.activeProfileId ?? 'default');
  return useFleet.getState();
};

/** Every page guide and first-use introduction in the app. A new one belongs here too. */
export const FIRST_VISITS: FirstVisit[] = [
  page('library', 'Library', 'artifacts'),
  page('plugins', 'Plugins', 'plugins'),
  page('skills', 'Skills', 'skills'),
  page('connectors', 'Connectors', 'connectors'),
  page('design', 'Design', 'design'),
  page('memory', 'Memory', 'memory'),
  { id: 'fleet', title: 'Fleet', view: 'fleet', seen: () => fleet().setupSeen, setSeen: (seen) => fleet().markSetup(seen) },
  {
    id: 'zones', title: 'Multi-agent zones', when: 'Shows the next time you pick Multi-agent in the View menu.',
    seen: () => loadWallState(storage(), useStore.getState().settings?.commandWall).zonesIntro === true,
    setSeen: async (seen) => {
      const wall = { ...loadWallState(storage(), useStore.getState().settings?.commandWall), zonesIntro: seen };
      useStore.setState({ settings: await window.nekko.updateSettings({ commandWall: toWallSetting(wall) }) });
      saveWallState(storage(), wall);
    },
  },
  {
    id: 'dictation', title: 'Dictation', when: 'Shows the next time you press the mic.',
    seen: () => useStore.getState().settings?.voice?.introSeen === true,
    setSeen: async (seen) => {
      useStore.setState({ settings: await window.nekko.updateSettings({ voice: { ...useStore.getState().settings?.voice, introSeen: seen } }) });
    },
  },
  media('image', 'Photo'),
  media('video', 'Video'),
];

/** Set each one in turn: two of them write the same settings file. */
export async function setAllSeen(visits: FirstVisit[], seen: boolean): Promise<void> {
  for (const v of visits) await v.setSeen(seen);
}
