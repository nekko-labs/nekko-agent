/**
 * Saved modes from a phone (decision 0187, issue #5135).
 *
 * A phone reads the computer's modes in `settings:get` (`savedModes`, the
 * effective list, and `defaultSavedModeId`) and a chat's `savedModeId` in the
 * chat itself. It changes them through two channels the computer handles, so a
 * phone never assembles a mode's settings:
 *
 * - `savedModes:apply(chatId, modeId)` puts the chat in a saved mode, as the
 *   desktop Mode panel does (one session-options write that includes
 *   `savedModeId`). A signed Change proof is needed when it would raise the
 *   chat's approvals or change a guarded chat option (`PHONE_GUARDED_OPTION_KEYS`);
 *   the computer decides that. A move into Sandbox is not made (the desktop
 *   opens a setup dialog): the reply says `needsComputer: 'sandbox'`.
 * - `savedModes:edit(op)` changes the list itself and always takes a proof.
 *
 * Only the request's shape is checked here, in the same words as the Rust gate
 * (`crates/nekko-remote/src/phone_modes.rs`); the daemon does the rest
 * (`crates/nekkod/src/saved_modes.rs`).
 */
import { STARTER_MODES } from './saved-modes.js';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const own = (o: Obj, k: string) => Object.prototype.hasOwnProperty.call(o, k);

export const PHONE_SAVED_MODES = {
  applyChannel: 'savedModes:apply',
  editChannel: 'savedModes:edit',
  /** The `kind` of a `savedModes:edit` operation, and the fields each takes besides `kind`. */
  kinds: {
    saveFromChat: ['chatId', 'name', 'star'],
    updateFromChat: ['chatId', 'modeId'],
    rename: ['modeId', 'name'],
    duplicate: ['modeId'],
    delete: ['modeId'],
    star: ['modeId'],
  },
  /** A mode's name: trimmed, 1 to this many UTF-16 units, no control characters. */
  nameChars: 32,
  chatIdChars: 128,
  /** A mode id as `reusable` sync accepts it: letters, digits, `-`, `_`, `.`. */
  modeIdChars: 128,
  /** What a phone receives of each mode, and of its `options` (a mode's other keys, such as the retired `workMode`, stay on the computer). */
  view: ['icon', 'id', 'name', 'options'],
  optionKeys: [
    'approachSkills',
    'disabledConnectors',
    'disabledMcpServers',
    'disabledTools',
    'effort',
    'executionMode',
    'guidance',
    'incognito',
    'memory',
    'mode',
    'models',
    'offline',
    'orchestrationMode',
    'toolApproach',
  ],
  /** The list a computer that never saved one holds (`STARTER_MODES`), so the Rust gate can answer for it. */
  starters: STARTER_MODES,
} as const;

/** `[code, detail]`: a `PhoneAccessCode` and what it is about. */
export type PhoneSavedModesProblem = [code: 'option-denied' | 'value-invalid', detail: string];

const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** A mode name as the computer stores it (trimmed), or null when it is not one. */
export function phoneSavedModeName(name: unknown): string | null {
  if (typeof name !== 'string') return null;
  const trimmed = name.trim();
  return trimmed.length >= 1 && trimmed.length <= PHONE_SAVED_MODES.nameChars && !CONTROL.test(trimmed) ? trimmed : null;
}

const chatIdOk = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= PHONE_SAVED_MODES.chatIdChars;
const modeIdOk = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= PHONE_SAVED_MODES.modeIdChars && /^[A-Za-z0-9_.-]+$/.test(v);

/**
 * A `savedModes:apply` or `savedModes:edit` call checked: the problem, or the
 * arguments the computer is called with (an edit's name trimmed, and only the
 * fields its kind takes).
 */
export function screenPhoneSavedModes(channel: string, args: unknown[]): { problem: PhoneSavedModesProblem } | { callArgs: unknown[] } {
  if (channel === PHONE_SAVED_MODES.applyChannel) {
    if (args.length > 2) return { problem: ['option-denied', 'extra argument'] };
    if (!chatIdOk(args[0])) return { problem: ['value-invalid', 'chat id'] };
    if (!modeIdOk(args[1])) return { problem: ['value-invalid', 'mode id'] };
    return { callArgs: [args[0], args[1]] };
  }
  if (args.length > 1) return { problem: ['option-denied', 'extra argument'] };
  const op = args[0];
  if (!isObj(op)) return { problem: ['value-invalid', 'saved mode edit'] };
  const kinds = PHONE_SAVED_MODES.kinds as Record<string, readonly string[]>;
  const kind = op.kind;
  if (typeof kind !== 'string' || !own(kinds, kind)) return { problem: ['value-invalid', 'kind'] };
  const fields = kinds[kind];
  for (const key of Object.keys(op)) {
    if (key !== 'kind' && !fields.includes(key)) return { problem: ['option-denied', key] };
  }
  const out: Obj = { kind };
  for (const key of fields) {
    const v = op[key];
    if (key === 'chatId') {
      if (!chatIdOk(v)) return { problem: ['value-invalid', 'chat id'] };
      out.chatId = v;
    } else if (key === 'modeId') {
      // `star` may clear the star with `modeId: null`; it still has to say so.
      if (kind === 'star' && v === null) out.modeId = null;
      else if (!modeIdOk(v)) return { problem: ['value-invalid', 'mode id'] };
      else out.modeId = v;
    } else if (key === 'name') {
      const name = phoneSavedModeName(v);
      if (name === null) return { problem: ['value-invalid', 'name'] };
      out.name = name;
    } else if (key === 'star') {
      if (own(op, 'star') && typeof v !== 'boolean') return { problem: ['value-invalid', 'star'] };
      if (typeof v === 'boolean') out.star = v;
    }
  }
  return { callArgs: [out] };
}

/** One saved mode as a phone receives it, or null when the entry is not a mode. */
function phoneModeView(mode: unknown): Obj | null {
  if (!isObj(mode) || typeof mode.id !== 'string' || typeof mode.name !== 'string' || !isObj(mode.options)) return null;
  const options: Obj = {};
  for (const key of PHONE_SAVED_MODES.optionKeys) if (own(mode.options, key)) options[key] = mode.options[key];
  return { id: mode.id, name: mode.name, icon: typeof mode.icon === 'string' ? mode.icon : '', options };
}

/**
 * The computer's saved modes as a phone sees them: the effective list (what is
 * stored, or the starters until the first write), each as `{ id, name, icon,
 * options }`, and the starred mode's id when there is one.
 */
export function phoneSavedModesView(settings: unknown): { savedModes: Obj[]; defaultSavedModeId?: string } {
  const stored = isObj(settings) && Array.isArray(settings.savedModes) ? settings.savedModes : PHONE_SAVED_MODES.starters;
  const out: { savedModes: Obj[]; defaultSavedModeId?: string } = {
    savedModes: stored.map(phoneModeView).filter((m): m is Obj => m !== null),
  };
  const star = isObj(settings) ? settings.defaultSavedModeId : undefined;
  if (typeof star === 'string' && star !== '') out.defaultSavedModeId = star;
  return out;
}
