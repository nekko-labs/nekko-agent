import { describe, expect, it } from 'vitest';
import type { CloudStatus } from '@nekko-agent/shared';
import { lookSyncs, yourLookHelp } from './YourLookSection.js';

describe('Settings > Look and layout > Your look (#4335)', () => {
  it('syncs whenever this computer is signed in with Sync on', () => {
    const s = (sync: Partial<NonNullable<CloudStatus['sync']>> | null, signedIn = true) => ({ signedIn, sync } as CloudStatus);
    expect(lookSyncs(s({ enabled: true }))).toBe(true);
    expect(lookSyncs(s({ enabled: false }))).toBe(false);
    expect(lookSyncs(s({ enabled: true }, false))).toBe(false);
    expect(lookSyncs(null)).toBe(false);
  });

  it('says the look is the same everywhere, or how to make it so', () => {
    expect(yourLookHelp(true)).toContain('the same on every computer that syncs');
    expect(yourLookHelp(false)).toContain('Turn on Sync');
  });
});
