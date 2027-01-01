import { describe, expect, it } from 'vitest';
import { fleetLinkIdOf, syncedComputerColor, type ComputerStatus, type SessionSummary } from '@nekko-agent/shared';
import { connectedTwin, liveChatOf, syncedBlock, syncedComputer, syncedHomes, withoutShadowedCopies } from './syncedComputers.js';

const chat = (id: string, extra: Partial<SessionSummary> = {}) => ({ id, title: id, createdAt: 1, updatedAt: 1, ...extra }) as SessionSummary;
const laptop = { deviceId: 'dev-laptop', device: 'Laptop' };
const studio = { deviceId: 'dev-studio', device: 'Studio' };
const gomi = { id: 'gomi1234', name: 'laptop', color: 2, state: 'offline', icon: 'tower' } as ComputerStatus;

describe('chats from other computers through Nekko Cloud (#3143)', () => {
  it('lists each other computer once, in the order the list names them', () => {
    const list = [chat('s_1'), chat('s_2', { home: studio }), chat('s_3', { home: laptop }), chat('s_4', { home: studio })];
    expect(syncedHomes(list)).toEqual([studio, laptop]);
    expect(syncedHomes(list)).toBe(syncedHomes(list));
    expect(syncedHomes([chat('s_1')])).toEqual([]);
  });

  it('names a synced computer in a stable colour, or as the connected computer of the same name', () => {
    expect(syncedComputer(studio, [])).toEqual({ id: 'cloud:dev-studio', name: 'Studio', color: syncedComputerColor('dev-studio') });
    expect(syncedComputerColor('dev-studio')).toBe(syncedComputerColor('dev-studio'));
    expect(syncedComputer({ deviceId: 'x', device: ' ' }, []).name).toBe('Another computer');
    // A connected computer named the same lends its colour, icon and state.
    expect(connectedTwin(laptop, [gomi])).toBe(gomi);
    expect(syncedComputer(laptop, [gomi])).toBe(gomi);
    expect(connectedTwin(studio, [gomi])).toBeNull();
  });

  it('lists a chat once when a connected computer shows it live and Nekko Cloud synced it too', () => {
    const online = [{ ...gomi, state: 'online' }] as ComputerStatus[];
    const list = [chat('s_1'), chat('s_2', { home: laptop }), chat('@gomi1234:s_2'), chat('s_3', { home: laptop })];
    expect(withoutShadowedCopies(list, online).map((s) => s.id)).toEqual(['s_1', '@gomi1234:s_2', 's_3']);
    const plain = [chat('s_1'), chat('@gomi1234:s_1')];
    expect(withoutShadowedCopies(plain, online)).toBe(plain);
  });

  it('lists the synced copy instead while that computer is offline, since it holds the transcript (#5097)', () => {
    const list = [chat('s_1'), chat('s_2', { home: laptop }), chat('@gomi1234:s_2'), chat('@gomi1234:s_4')];
    expect(withoutShadowedCopies(list, [gomi]).map((s) => s.id)).toEqual(['s_1', 's_2', '@gomi1234:s_4']);
    expect(withoutShadowedCopies(list, [{ ...gomi, state: 'connecting' }]).map((s) => s.id)).toEqual(['s_1', 's_2', '@gomi1234:s_4']);
    // The same list, its computer back online: the live chat again.
    expect(withoutShadowedCopies(list, [{ ...gomi, state: 'online' }]).map((s) => s.id)).toEqual(['s_1', '@gomi1234:s_2', '@gomi1234:s_4']);
  });

  it('says where a copy is from where its composer would be, and what lets it carry on', () => {
    expect(syncedBlock(laptop)).toBe('From Laptop, through Nekko Cloud. Turn on Remote access there to carry it on from here');
  });
});

describe('a synced copy opens as its live chat once its computer is connected (#3795)', () => {
  // A computer of this account, linked with no pairing: its id comes from its account device id.
  const deviceId = '7e1f0a9c-2b3d-4e5f-8a6b-9c0d1e2f3a4b';
  const desk = { deviceId, device: 'gomi' };
  const account = { id: fleetLinkIdOf(deviceId), name: 'gomi', color: 0, state: 'online', account: true } as ComputerStatus;

  it('names the link the way the engine does', () => {
    expect(fleetLinkIdOf(deviceId)).toBe('f7e1f0a9c2b3');
  });

  it('finds an account computer by its id, even under another name', () => {
    expect(connectedTwin(desk, [{ ...account, name: 'Desk' }])?.id).toBe('f7e1f0a9c2b3');
  });

  it('is the live chat only once that computer lists it', () => {
    const copy = chat('s_9', { home: desk });
    expect(liveChatOf('s_9', desk, [account], [copy])).toBeNull();
    expect(liveChatOf('s_9', desk, [account], [copy, chat('@f7e1f0a9c2b3:s_9')])).toBe('@f7e1f0a9c2b3:s_9');
    expect(liveChatOf('s_9', desk, [], [copy, chat('@f7e1f0a9c2b3:s_9')])).toBeNull();
  });

  it('stays the copy while that computer is offline, so its transcript still opens (#5097)', () => {
    const copy = chat('s_9', { home: desk });
    const listed = [copy, chat('@f7e1f0a9c2b3:s_9')];
    expect(liveChatOf('s_9', desk, [{ ...account, state: 'offline' }], listed)).toBeNull();
    expect(liveChatOf('s_9', desk, [{ ...account, state: 'connecting' }], listed)).toBeNull();
  });
});
