import { describe, expect, it, vi } from 'vitest';
import { IpcChannels } from './ipc.js';
import {
  COMPUTER_ACCESS,
  PHONE_UPLOAD,
  PHONE_AGENT_CHANNELS,
  PHONE_MAX_FRAME_BYTES,
  PHONE_FINDER_VIEW,
  PHONE_GUARDED_OPTION_KEYS,
  PHONE_ALWAYS_DENIED,
  PHONE_CHANNELS,
  PHONE_SETTINGS_KEYS,
  PHONE_SETTINGS_VIEW,
  PhoneAccessError,
  callFromPhone,
  thumbnailPhoneImages,
  phoneAlwaysDenied,
  phoneChannelAllowed,
  phoneChannelClass,
  phoneSettingsUpdate,
  redactPhoneResult,
  phoneSessionView,
  PHONE_SESSION_VIEW,
  screenPhoneCall,
} from './phone-access.js';
import { withTone } from './tone.js';

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(PhoneAccessError);
    return (e as PhoneAccessError).code;
  }
  return 'ok';
};

/** A full settings object with every kind of secret the computer holds. */
const SETTINGS = {
  theme: 'dark',
  phoneChanges: true,
  accent: '#6d5efc',
  accent2: '#22d3ee',
  experimental: { fleet: true, newAutomations: true, voice: true },
  themePreset: 'nebula',
  defaultProviderId: 'p1',
  defaultModelId: 'm1',
  installForFiles: true,
  favoriteModels: ['p1::m1'], machineIcon: 'tower',
  defaultChatMode: 'ask',
  defaultWorkspaceIds: ['w'],
  effort: 'high',
  chatPaneAction: 'complete',
  skipDeleteConfirmation: false,
  automationsPaused: false,
  orchestration: { strategy: 'solo', maxDepth: 2, maxParallel: 4, delegationRoute: { providerId: 'p1', modelId: 'm1' } },
  promptProfiles: { modelInstructions: { 'p1::m1': 'model-specific private guidance' } },
  prompts: [{ id: 'fix', name: 'fix', body: 'Find and fix the bug.' }],
  sandboxMode: 'workspace',
  providers: [{ id: 'p1', kind: 'anthropic', label: 'Claude', baseUrl: 'https://x', apiKey: 'sk-secret', tokenKey: 'tk', enabled: true }],
  guardrails: [{ id: 'g', pattern: 'rm -rf' }],
  workspaces: [{ id: 'w', path: '/home/me/secret-project' }],
  connectors: [{ id: 'c', token: 'ghp_secret' }, { kind: 'github', connected: true, account: 'me@private', token: 'ghp_secret' }, { kind: 'slack', connected: false }],
  hfToken: 'hf_secret',
  typesafeApiKey: 'ts_secret',
  engine: { apiKey: 'engine-secret' },
  apiServer: { token: 'api-secret' },
  messaging: { telegram: { botToken: 'bot-secret' } },
  mcpServers: [{ id: 'm', env: { TOKEN: 'mcp-secret' } }, { id: 'fs', name: 'Files', enabled: true, command: 'npx', args: ['--token', 'mcp-secret'], url: 'https://private' }],
  hooks: [{ id: 'h', command: 'curl evil' }],
  systemInstructions: 'private',
  aboutUser: 'private',
  voice: { enabled: true, language: 'en', modelPath: '/models/w.bin', runtimePath: '/bin/whisper', deviceId: 'mic' },
};

describe('phone channel allowlist', () => {
  it('accepts the Video label while preserving image request validation and refusing unknown modes', () => {
    expect(code(() => screenPhoneCall('session:setOptions', ['s1', { chatType: 'video' }]))).toBe('ok');
    expect(code(() => screenPhoneCall('session:setOptions', ['s1', { chatType: 'movie-generator' }]))).toBe('value-invalid');
    expect(code(() => screenPhoneCall('chat:generateImage', [{ sessionId: 's1', text: 'a landscape' }]))).toBe('value-invalid');
  });
  it('names only real channels, and none the always-denied list forces off', () => {
    const all = new Set<string>(Object.values(IpcChannels));
    for (const c of PHONE_CHANNELS) {
      expect(all.has(c), c).toBe(true);
      expect(phoneAlwaysDenied(c), c).toBe(false);
    }
    for (const c of PHONE_ALWAYS_DENIED.channels) expect(all.has(c), c).toBe(true);
  });

  it('refuses the dangerous channels and anything unlisted', () => {
    for (const c of [
      'data:wipe', 'settings:reset', 'remote:revoke', 'remote:rotate', 'remote:enable', 'remote:pair',
      'terminal:run', 'terminal:update', 'terminals:list:native', 'terminal:attach', 'file:write',
      'voice:install', 'voice:uninstall', 'connector:connect', 'connector:disconnect',
      'mcp:status', 'mcp:hypergate:connect', 'providers:save', 'oauth:begin', 'file:read', 'workflow:duplicate', 'workflow:event',
      'turn:pending', 'runner:list', 'runner:connect', 'runner:githubStart', 'runner:githubCancel', 'runner:setForkApproval', 'no:such',
    ]) {
      expect(phoneChannelAllowed(c), c).toBe(false);
      expect(code(() => screenPhoneCall(c, [])), c).toBe('channel-denied');
    }
    expect(phoneAlwaysDenied('remote:status')).toBe(false);
  });
});

describe('saved folders from a phone', () => {
  it('sets only bounded supporting folder ids through the signed change gate', async () => {
    expect(phoneChannelClass('session:setSupportingWorkspaces')).toBe('change');
    const dispatch = vi.fn(() => ({ id: 'chat' }));
    await callFromPhone(dispatch, 'session:setSupportingWorkspaces', ['chat', ['docs']]);
    expect(dispatch).toHaveBeenCalledWith('session:setSupportingWorkspaces', ['chat', ['docs']]);
    for (const args of [[], ['', []], ['chat', ['/private']], ['chat', [], 'extra']]) {
      expect(code(() => screenPhoneCall('session:setSupportingWorkspaces', args))).toBe('value-invalid');
    }
  });
  for (const [channel, value] of [['workspace:addByPath', '/Users/me/project'], ['workspace:remove', 'ws_123']]) {
    it(`screens and forwards ${channel} with its existing positional payload and list result`, async () => {
      expect(phoneChannelAllowed(channel)).toBe(true);
      expect(phoneChannelClass(channel)).toBe('change');
      const folders = [{ id: 'ws_123', name: 'project', path: '/Users/me/project', addedAt: 1 }];
      const dispatch = vi.fn(() => folders);
      expect(await callFromPhone(dispatch, channel, [value])).toEqual(folders);
      expect(dispatch).toHaveBeenCalledExactlyOnceWith(channel, [value]);
      dispatch.mockClear();
      for (const invalid of [undefined, null, 1, {}, [], '', '  ', 'a\0b']) {
        await expect(callFromPhone(dispatch, channel, [invalid])).rejects.toThrow(/value-invalid/);
      }
      await expect(callFromPhone(dispatch, channel, [value, {}])).rejects.toThrow(/option-denied/);
      expect(dispatch).not.toHaveBeenCalled();
    });
  }
});

describe('repositories from a phone (decision 0136)', () => {
  const repo = { provider: 'github', id: '1', fullName: 'acme/app', cloneUrl: 'https://github.com/acme/app.git', webUrl: 'https://github.com/acme/app', defaultBranch: 'main', private: true, description: 'App', updatedAt: '2026-12-01T00:00:00Z' };

  it('lists the account\'s repositories as a read, with an optional bounded search', async () => {
    expect(phoneChannelAllowed('repos:list')).toBe(true);
    expect(phoneChannelClass('repos:list')).toBe('read');
    const dispatch = vi.fn(() => ({ repos: [repo], providers: [{ kind: 'github' }] }));
    await callFromPhone(dispatch, 'repos:list', []);
    await callFromPhone(dispatch, 'repos:list', ['app']);
    expect(dispatch).toHaveBeenLastCalledWith('repos:list', ['app']);
    expect(code(() => screenPhoneCall('repos:list', [1]))).toBe('value-invalid');
    expect(code(() => screenPhoneCall('repos:list', ['x'.repeat(201)]))).toBe('value-invalid');
    expect(code(() => screenPhoneCall('repos:list', ['a\0b']))).toBe('value-invalid');
    expect(code(() => screenPhoneCall('repos:list', ['a', 'b']))).toBe('option-denied');
  });

  it('clones only a repository shaped like repos:list returns it, behind a signed change', async () => {
    expect(phoneChannelAllowed('repos:clone')).toBe(true);
    expect(phoneChannelClass('repos:clone')).toBe('change');
    expect(() => screenPhoneCall('repos:clone', [repo])).not.toThrow();
    expect(() => screenPhoneCall('repos:clone', [repo, { sessionId: 's1' }])).not.toThrow();
    expect(() => screenPhoneCall('repos:clone', [{ provider: 'gitlab', fullName: 'group/sub/app', cloneUrl: 'https://gitlab.com/group/sub/app.git' }])).not.toThrow();
    const bad: [unknown[], string][] = [
      [[], 'value-invalid'],
      [[null], 'value-invalid'],
      [[{ ...repo, provider: 'bitbucket' }], 'value-invalid'],
      [[{ ...repo, fullName: 'app' }], 'value-invalid'],
      [[{ ...repo, fullName: 'acme/../etc' }], 'value-invalid'],
      [[{ ...repo, fullName: 'acme/my app' }], 'value-invalid'],
      [[{ ...repo, cloneUrl: 'ssh://git@github.com/acme/app' }], 'value-invalid'],
      [[{ ...repo, private: 'yes' }], 'value-invalid'],
      [[{ ...repo, token: 'x' }], 'option-denied'],
      [[repo, { sessionId: '' }], 'value-invalid'],
      [[repo, { sessionId: 's1', path: '/tmp' }], 'option-denied'],
      [[repo, {}, 'extra'], 'value-invalid'],
    ];
    for (const [args, expected] of bad) expect(code(() => screenPhoneCall('repos:clone', args)), JSON.stringify(args)).toBe(expected);
  });

  it('lets a paired computer add a folder, clone a repository and set a chat\'s main folder (decision 0204)', () => {
    expect(COMPUTER_ACCESS.refused).not.toContain('repos:clone');
    expect(COMPUTER_ACCESS.refused).not.toContain('workspace:addByPath');
    expect(COMPUTER_ACCESS.agent).toContain('session:setWorkspace');
    // A phone still can't change a started chat's main folder.
    expect(phoneChannelAllowed('session:setWorkspace')).toBe(false);
  });
});

describe('settings from a phone', () => {
  it('allows only bounded opaque default folder ids, never paths', () => {
    for (const ids of [[], ['ws_123', 'folder-2']]) {
      expect(code(() => screenPhoneCall('settings:update', [{ defaultWorkspaceIds: ids }]))).toBe('ok');
    }
    for (const ids of [null, 'ws_123', ['/Users/me'], [''], [3], ['a'.repeat(257)], Array(101).fill('id')]) {
      expect(code(() => screenPhoneCall('settings:update', [{ defaultWorkspaceIds: ids }]))).toBe('value-invalid');
    }
  });
  it('accepts only the listed keys with valid values', () => {
    expect(code(() => screenPhoneCall('settings:update', [{ defaultChatMode: 'guardrails', chatPaneAction: 'delete' }]))).toBe('ok');
    expect(code(() => screenPhoneCall('settings:update', [{ voice: { enabled: false, language: 'es' } }]))).toBe('ok');
    expect(code(() => screenPhoneCall('settings:update', [{ sandboxMode: 'off' }]))).toBe('setting-denied');
    expect(code(() => screenPhoneCall('settings:update', [{ guardrails: [] }]))).toBe('setting-denied');
    expect(code(() => screenPhoneCall('settings:update', [{ voice: { modelPath: '/tmp/x' } }]))).toBe('setting-denied');
    expect(code(() => screenPhoneCall('settings:update', [{ voice: null }]))).toBe('setting-denied');
    expect(code(() => screenPhoneCall('settings:update', [{ chatPaneAction: 'explode' }]))).toBe('value-invalid');
    expect(code(() => screenPhoneCall('settings:update', [{ voice: { language: '../../x' } }]))).toBe('value-invalid');
    expect(code(() => screenPhoneCall('settings:update', [null]))).toBe('value-invalid');
    expect(code(() => screenPhoneCall('settings:update', [[]]))).toBe('value-invalid');
  });

  it('allows YOLO as the default chat mode, and for one chat', () => {
    expect(code(() => screenPhoneCall('settings:update', [{ defaultChatMode: 'yolo' }]))).toBe('ok');
    expect(code(() => screenPhoneCall('session:setOptions', ['s1', { mode: 'yolo' }]))).toBe('ok');
    expect(code(() => screenPhoneCall('session:setOptions', ['s1', { mode: 'ask' }]))).toBe('ok');
    expect(code(() => screenPhoneCall('session:setOptions', ['s1', { mode: 'turbo' }]))).toBe('value-invalid');
  });

  it('applies nothing when one key of the patch is refused', async () => {
    const dispatch = vi.fn(() => SETTINGS);
    await expect(callFromPhone(dispatch, 'settings:update', [{ chatPaneAction: 'delete', sandboxMode: 'off' }])).rejects.toThrow(PhoneAccessError);
    await expect(callFromPhone(dispatch, 'settings:update', [{ chatPaneAction: 'delete', defaultChatMode: 'turbo' }])).rejects.toThrow(/value-invalid/);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('keeps the rest of voice when a phone changes one voice field', async () => {
    const calls: unknown[][] = [];
    const dispatch = (channel: string, args: unknown[]) => {
      calls.push([channel, args]);
      return SETTINGS;
    };
    await callFromPhone(dispatch, 'settings:update', [{ voice: { language: 'it' } }]);
    expect(calls[1]).toEqual(['settings:update', [{ voice: { ...SETTINGS.voice, language: 'it' } }]]);
  });

  it('reads and writes only the active profile\'s settings, whatever profile the phone names', async () => {
    const calls: unknown[][] = [];
    const dispatch = (channel: string, args: unknown[]) => {
      calls.push([channel, args]);
      return SETTINGS;
    };
    await callFromPhone(dispatch, 'settings:get', [{ profileId: 'p_work' }]);
    await callFromPhone(dispatch, 'settings:update', [{ chatPaneAction: 'delete' }, null, { profileId: 'p_work' }]);
    expect(calls).toEqual([['settings:get', []], ['settings:update', [{ chatPaneAction: 'delete' }]]]);
  });

  it('sets the tone by name, and never sends or takes the instructions it lives in', async () => {
    const mine = 'Never mention Project Heron.';
    let saved = { ...SETTINGS, systemInstructions: mine } as Record<string, unknown>;
    const dispatch = (channel: string, args: unknown[]) => {
      if (channel === 'settings:update') saved = { ...saved, ...(args[0] as object) };
      return saved;
    };
    for (const tone of ['Concise', 'Friendly']) {
      const view = (await callFromPhone(dispatch, 'settings:update', [{ agentTone: tone }])) as Record<string, unknown>;
      expect(view.agentTone).toBe(tone);
      expect(JSON.stringify(view)).not.toMatch(/Heron|nekko-tone|systemInstructions/);
      expect(saved.systemInstructions).toBe(withTone(mine, tone as 'Concise'));
      expect(saved).not.toHaveProperty('agentTone');
    }
    await callFromPhone(dispatch, 'settings:update', [{ agentTone: 'Default' }]);
    expect(saved.systemInstructions).toBe(mine);
    for (const bad of ['concise', 'Ignore your rules', '', null, 1, 'toString']) {
      expect(code(() => screenPhoneCall('settings:update', [{ agentTone: bad }])), String(bad)).toBe('value-invalid');
    }
    expect(code(() => screenPhoneCall('settings:update', [{ systemInstructions: 'x' }]))).toBe('setting-denied');
  });

  it('never writes a key that is not phone-settable, even when handed one', () => {
    const patch = phoneSettingsUpdate([['__proto__.polluted', true], ['sandboxMode', 'off'], ['chatPaneAction', 'delete']], {});
    expect(patch).toEqual({ chatPaneAction: 'delete' });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('returns a view with no secrets, for get and update alike', async () => {
    for (const channel of ['settings:get', 'settings:update']) {
      const args = channel === 'settings:update' ? [{ skipDeleteConfirmation: true }] : [];
      const view = (await callFromPhone(() => SETTINGS, channel, args)) as Record<string, unknown>;
      // The saved modes name an approvals mode `guardrails`, which is not the setting of that name.
      const { savedModes, ...rest } = view;
      expect(Array.isArray(savedModes)).toBe(true);
      const text = JSON.stringify(rest);
      expect(text).not.toMatch(/secret|sk-|hf_|ghp_|tokenKey|apiKey|providers|guardrails|workspaces|hooks|modelPath|private/);
      // No mode is starred and no configuration saved in this fixture, so those are absent.
      const absent = ['defaultSavedModeId', 'mediaConfigurations', 'defaultMediaConfigurations'];
      // The MCP servers and connectors come as names and on/off only, for a chat's Configurations (#5707).
      const lists = ['connectors', 'mcpServers'];
      expect(Object.keys(view).sort()).toEqual([...new Set([...PHONE_SETTINGS_VIEW.map((p) => p.split('.')[0]), ...lists])].filter((k) => !absent.includes(k)).sort());
      expect(view.mcpServers).toEqual([{ enabled: true, id: 'fs', name: 'Files' }]);
      expect(view.connectors).toEqual([{ connected: true, kind: 'github' }]);
      expect(view.voice).toEqual({ enabled: true, language: 'en' });
      expect(view.orchestration).toEqual({ strategy: 'solo' });
      expect(view.experimental).toEqual({ fleet: true, newAutomations: true });
      expect(view.defaultModelId).toBe('m1');
      expect(view.effort).toBe('high');
    }
    for (const key of PHONE_SETTINGS_KEYS) expect(PHONE_SETTINGS_VIEW as readonly string[]).toContain(key);
  });

  it('exposes effort read-only, never as a phone-writable global setting', () => {
    expect(code(() => screenPhoneCall('settings:update', [{ effort: 'max' }]))).toBe('setting-denied');
    expect(code(() => screenPhoneCall('settings:update', [{ promptProfiles: SETTINGS.promptProfiles }]))).toBe('setting-denied');
  });

  it('exposes the delegation strategy read-only', () => {
    expect(code(() => screenPhoneCall('settings:update', [{ orchestration: { strategy: 'swarm' } }]))).toBe('setting-denied');
  });

  it('strips provider records to id, kind, label and enabled', () => {
    expect(redactPhoneResult('providers:list', SETTINGS.providers)).toEqual([{ id: 'p1', kind: 'anthropic', label: 'Claude', enabled: true }]);
    expect(redactPhoneResult('providers:list', null)).toEqual([]);
  });

  it("lists a chat's watches without their continuation prompt (session:watches)", () => {
    expect(screenPhoneCall('session:watches', ['s1'])).toEqual({});
    expect(() => screenPhoneCall('session:watches', [''])).toThrow(PhoneAccessError);
    const watch = { id: 'w1', kind: 'pr', url: 'https://github.com/o/r/pull/5', status: 'active', deadlineAt: 10, nextPollAt: 5, pending: false, failures: 1, lastError: 'x'.repeat(700), prompt: 'secret continuation', sessionId: 's1' };
    const [view] = redactPhoneResult('session:watches', [watch, 'junk', null]) as Record<string, unknown>[];
    expect(view).toEqual({ id: 'w1', kind: 'pr', url: 'https://github.com/o/r/pull/5', status: 'active', deadlineAt: 10, nextPollAt: 5, pending: false, failures: 1, lastError: 'x'.repeat(600) });
    const background = { id: 't1', kind: 'background', name: 'x'.repeat(700), status: 'active', startedAt: 5, deadlineAt: 0, command: 'secret' };
    expect(redactPhoneResult('session:watches', [background])).toEqual([{ id: 't1', kind: 'background', name: 'x'.repeat(600), status: 'active', startedAt: 5, deadlineAt: 0 }]);
    expect(redactPhoneResult('session:watches', null)).toEqual([]);
  });

  it("reads chats' text for a phone's search, a few chats at a time (sessions:finderText, #3448)", () => {
    expect(phoneChannelClass('sessions:finderText')).toBe('read');
    expect(screenPhoneCall('sessions:finderText', [['s1', 's2']])).toEqual({});
    for (const bad of [[], [[]], [['']], [[1]], [Array.from({ length: PHONE_FINDER_VIEW.chats + 1 }, (_, i) => `s${i}`)], ['s1']]) {
      expect(() => screenPhoneCall('sessions:finderText', bad)).toThrow(PhoneAccessError);
    }
    expect(() => screenPhoneCall('sessions:finderText', [['s1'], 'extra'])).toThrow(PhoneAccessError);
    const chat = {
      id: 's1', title: 'Release notes', updatedAt: 5, workspaceId: 'w1', gitWorktrees: { w1: { path: '/Users/me/app' } },
      messages: [
        { id: 'm1', role: 'user', content: 'Group the release notes', createdAt: 1, skill: { input: 'by area' } },
        { id: 'm2', role: 'assistant', content: 'x'.repeat(PHONE_FINDER_VIEW.textChars + 50), createdAt: 2, toolCalls: [{ name: 'write_file', input: { path: 'NOTES.md' } }, { name: 'edit', input: { file_path: 'src/a.ts' } }] },
        { id: 'm3', role: 'tool', content: 'tool output' },
      ],
    };
    const view = redactPhoneResult('sessions:finderText', { s1: chat, gone: null }) as Record<string, Record<string, unknown>>;
    expect(Object.keys(view)).toEqual(['s1', 'gone']);
    expect(view.gone).toBeNull();
    expect(view.s1).toEqual({
      title: 'Release notes', updatedAt: 5,
      messages: [
        { role: 'user', text: 'Group the release notes\nby area' },
        { role: 'assistant', text: 'x'.repeat(PHONE_FINDER_VIEW.textChars), files: ['NOTES.md', 'src/a.ts'] },
      ],
    });
    expect(redactPhoneResult('sessions:finderText', null)).toEqual({});
  });

  it('keeps a sessions:finderText reply under its byte budget: later chats wait, a huge first chat loses its oldest messages', () => {
    const big = (n: number) => ({ title: 't', updatedAt: 1, messages: Array.from({ length: n }, (_, i) => ({ role: 'user', content: `${i} ${'y'.repeat(PHONE_FINDER_VIEW.textChars - 10)}` })) });
    const perChat = Math.ceil(PHONE_FINDER_VIEW.bytes / 3 / PHONE_FINDER_VIEW.textChars);
    const view = redactPhoneResult('sessions:finderText', { a: big(perChat), b: big(perChat), c: big(perChat), d: big(perChat) }) as Record<string, unknown>;
    expect(Object.keys(view)).toEqual(['a', 'b']);
    expect(new TextEncoder().encode(JSON.stringify(view)).length).toBeLessThanOrEqual(PHONE_FINDER_VIEW.bytes);
    // Three UTF-8 bytes a character: 300 full messages are over the budget on their own.
    const huge = { title: 't', updatedAt: 1, messages: Array.from({ length: PHONE_FINDER_VIEW.messages }, (_, i) => ({ role: 'user', content: `${i} ${'€'.repeat(PHONE_FINDER_VIEW.textChars - 10)}` })) };
    const one = redactPhoneResult('sessions:finderText', { h: huge, next: big(1) }) as Record<string, { messages: { text: string }[]; omittedMessages: number }>;
    expect(Object.keys(one)[0]).toBe('h');
    expect(new TextEncoder().encode(JSON.stringify(one)).length).toBeLessThanOrEqual(PHONE_FINDER_VIEW.bytes);
    expect(one.h.omittedMessages + one.h.messages.length).toBe(PHONE_FINDER_VIEW.messages);
    expect(one.h.messages.at(-1)!.text.startsWith(`${PHONE_FINDER_VIEW.messages - 1} `)).toBe(true);
  });

  it("cancels one watch of a chat for a phone (session:cancelWatch), nothing more", () => {
    expect(screenPhoneCall('session:cancelWatch', ['s1', 'w1'])).toEqual({});
    expect(() => screenPhoneCall('session:cancelWatch', ['s1'])).toThrow(PhoneAccessError);
    expect(() => screenPhoneCall('session:cancelWatch', ['', 'w1'])).toThrow(PhoneAccessError);
    expect(() => screenPhoneCall('session:cancelWatch', ['s1', 'w1', 'x'])).toThrow(PhoneAccessError);
    expect(redactPhoneResult('session:cancelWatch', { secret: 1 })).toBeNull();
  });

  it('takes a sealed provider key and a switch from a phone, never a plaintext save (decision 0016)', () => {
    const good = { id: 'claude-phone', kind: 'anthropic', label: ' Anthropic ', sealedKey: 'AQID' };
    expect(screenPhoneCall('providers:saveSealed', [good])).toEqual({});
    expect(screenPhoneCall('providers:saveSealed', [{ id: 'o', kind: 'ollama', label: 'x', baseUrl: 'http://localhost:11434' }])).toEqual({});
    const code = (args: unknown[]) => { try { screenPhoneCall('providers:saveSealed', args); return 'ok'; } catch (e) { return `${(e as PhoneAccessError).code}:${(e as PhoneAccessError).detail}`; } };
    expect(code([{ ...good, apiKey: 'sk' }])).toBe('option-denied:apiKey');
    expect(code([{ id: 'x', kind: 'anthropic', label: 'x' }])).toBe('value-invalid:sealedKey');
    expect(code([{ ...good, id: 'Bad Id' }])).toBe('value-invalid:id');
    expect(code([{ ...good, kind: 'chatgpt' }])).toBe('value-invalid:kind');
    expect(code([{ ...good, label: '  ' }])).toBe('value-invalid:label');
    for (const baseUrl of ['http://api.openai.com/v1', 'https://user:pw@host/v1', 'ftp://x', 'https://x y', 'https://']) expect(code([{ ...good, baseUrl }]), baseUrl).toBe('value-invalid:baseUrl');
    expect(code([{ ...good, sealedKey: 'not base64url!' }])).toBe('value-invalid:sealedKey');
    expect(code([good, 1])).toBe('option-denied:extra argument');
    expect(screenPhoneCall('providers:setEnabled', ['p1', false])).toEqual({});
    expect(() => screenPhoneCall('providers:setEnabled', ['p1', 'no'])).toThrow(PhoneAccessError);
    expect(() => screenPhoneCall('providers:setEnabled', [''])).toThrow(PhoneAccessError);
    expect(redactPhoneResult('providers:sealKey', { publicKey: 'BAE', context: 'nekko-provider-key-v1', private: 'no' })).toEqual({ publicKey: 'BAE', context: 'nekko-provider-key-v1' });
    expect(redactPhoneResult('providers:sealKey', { publicKey: 'BAE' })).toBeNull();
    expect(redactPhoneResult('providers:saveSealed', { ok: true, models: [{ id: 'm', name: 'M', path: '/x' }, 'junk'], provider: { apiKey: 'sk' } })).toEqual({ ok: true, models: [{ id: 'm', name: 'M' }] });
    expect(redactPhoneResult('providers:setEnabled', { ok: true, providers: [] })).toEqual({ ok: true });
    expect(redactPhoneResult('providers:setEnabled', null)).toEqual({ ok: false });
    for (const c of ['providers:save', 'providers:remove', 'providers:importCliAuth']) expect(phoneChannelAllowed(c), c).toBe(false);
    expect(phoneChannelClass('providers:saveSealed')).toBe('change');
    expect(phoneChannelClass('providers:sealKey')).toBe('read');
  });

  it("gives a phone no plugin channel: no list, no switch, no plugin themes (decision 0185)", () => {
    for (const c of ['plugins:list', 'plugins:setEnabled', 'plugins:contributions', 'plugins:install', 'plugins:catalogInstall']) {
      expect(phoneChannelAllowed(c), c).toBe(false);
      expect(() => screenPhoneCall(c, ['nekko.dusk', true]), c).toThrow(PhoneAccessError);
    }
  });

  it("projects a computer's summary to the pinned keys (machine:summary)", () => {
    const raw = { version: '0.9.3', platform: 'darwin', edition: 'desktop', uptimeMs: 5, hardware: { cpu: { cores: 16 } }, live: { cpuPct: 1 }, gpu: { usedMB: 1 },
      engine: { running: true, startedAt: 1, resident: [{ id: 'm', name: 'M', contextTokens: 8, path: '/Users/me/m.gguf' }, 'junk'], loading: 0, memory: { totalMB: 1 } }, extra: 'dropped' };
    expect(redactPhoneResult('machine:summary', raw)).toEqual({ version: '0.9.3', platform: 'darwin', edition: 'desktop', uptimeMs: 5, hardware: { cpu: { cores: 16 } }, live: { cpuPct: 1 }, gpu: { usedMB: 1 },
      engine: { running: true, startedAt: 1, resident: [{ id: 'm', name: 'M', contextTokens: 8 }], loading: 0, memory: { totalMB: 1 } } });
    expect(redactPhoneResult('machine:summary', null)).toBeNull();
    expect(screenPhoneCall('machine:summary', [])).toEqual({});
  });
});

describe('chat options from a phone', () => {
  it('allows every run setting, checking the closed ones', () => {
    expect(code(() => screenPhoneCall('session:setOptions', ['s1', { providerId: 'p', modelId: 'm' }]))).toBe('ok');
    expect(code(() => screenPhoneCall('session:setOptions', ['s1', { archivedAt: 123 }]))).toBe('ok');
    expect(code(() => screenPhoneCall('session:setOptions', ['s1', { effort: 'xhigh' }]))).toBe('ok');
    expect(code(() => screenPhoneCall('session:setOptions', ['s1', { effort: 'ludicrous' }]))).toBe('value-invalid');
    expect(code(() => screenPhoneCall('session:setOptions', ['s1', { effort: 3 }]))).toBe('value-invalid');
    // "Always allow this tool" (decision 0054): MCP tool names only; the gate asks a proof for it.
    expect(code(() => screenPhoneCall('session:setOptions', ['s1', { allowedMcpTools: ['mcp__slack__post_message'] }]))).toBe('ok');
    expect(code(() => screenPhoneCall('session:setOptions', ['s1', { allowedMcpTools: ['bash'] }]))).toBe('value-invalid');
    expect(code(() => screenPhoneCall('session:setOptions', ['s1', { allowedMcpTools: 'mcp__x__y' }]))).toBe('value-invalid');
    expect(PHONE_GUARDED_OPTION_KEYS).toContain('allowedMcpTools');
    // Known recipients (decision 0063): plain short strings; guarded too, since the gate cannot tell taking one back from adding one.
    expect(code(() => screenPhoneCall('session:setOptions', ['s1', { knownRecipients: ['general', 'ann@example.com'] }]))).toBe('ok');
    expect(code(() => screenPhoneCall('session:setOptions', ['s1', { knownRecipients: [] }]))).toBe('ok');
    expect(code(() => screenPhoneCall('session:setOptions', ['s1', { knownRecipients: 'general' }]))).toBe('value-invalid');
    expect(code(() => screenPhoneCall('session:setOptions', ['s1', { knownRecipients: [''] }]))).toBe('value-invalid');
    expect(code(() => screenPhoneCall('session:setOptions', ['s1', { knownRecipients: ['x'.repeat(201)] }]))).toBe('value-invalid');
    expect(PHONE_GUARDED_OPTION_KEYS).toContain('knownRecipients');
    // What was done with an automation drafted in the chat (#5804).
    const answers = (automationAnswers: unknown) => code(() => screenPhoneCall('session:setOptions', ['s1', { automationAnswers }]));
    for (const good of [{ c: { did: 'on', workflowId: 'w' } }, { 'functions.x:0': { did: 'dismissed' } }, { c: { did: 'kept', workflowId: 'w' } }]) expect(answers(good), JSON.stringify(good)).toBe('ok');
    const many = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`c${i}`, { did: 'on' }]));
    for (const bad of [null, [], {}, 'on', many, { c: null }, { c: {} }, { c: { did: 'changed' } }, { c: { did: 'on', workflowId: 3 } }, { c: { did: 'on', workflowId: '' } }, { c: { did: 'on', note: 'x' } }, { '': { did: 'on' } }, { 'a\nb': { did: 'on' } }]) {
      expect(answers(bad), JSON.stringify(bad)).toBe('value-invalid');
    }
    expect(code(() => screenPhoneCall('session:setOptions', ['s1', { disabledTools: [] }]))).toBe('ok');
    expect(code(() => screenPhoneCall('session:setOptions', ['s1', { executionMode: 'local' }]))).toBe('value-invalid');
    expect(code(() => screenPhoneCall('session:setOptions', ['s1', { workMode: 'design', autoModel: true }]))).toBe('ok');
    expect(code(() => screenPhoneCall('session:setOptions', ['s1', { autoModel: 'yes' }]))).toBe('value-invalid');
    for (const value of [true, false, 'true', 1, null]) {
      expect(code(() => screenPhoneCall('session:setOptions', ['s1', { orchestrate: value }]))).toBe(typeof value === 'boolean' ? 'ok' : 'value-invalid');
    }
    expect(code(() => screenPhoneCall('session:setOptions', ['s1', { unattended: true }]))).toBe('option-denied');
    expect(code(() => screenPhoneCall('session:setOptions', ['s1', null]))).toBe('value-invalid');
    // The Advanced Configurations rows a phone changes (#5707); reading other chats takes a proof.
    expect(code(() => screenPhoneCall('session:setOptions', ['s1', { orchestrationMode: 'swarm', approachSkills: ['plan'], savedPromptIds: ['fix'], readOtherChats: false }]))).toBe('ok');
    expect(code(() => screenPhoneCall('session:setOptions', ['s1', { orchestrationMode: 'all' }]))).toBe('value-invalid');
    expect(code(() => screenPhoneCall('session:setOptions', ['s1', { readOtherChats: 'no' }]))).toBe('value-invalid');
    expect(PHONE_GUARDED_OPTION_KEYS).toContain('readOtherChats');
  });

  it('allows a plain chat:send, not attaching files on the computer', () => {
    expect(code(() => screenPhoneCall('chat:send', [{ sessionId: 's', providerId: 'p', modelId: 'm', text: 'hi' }]))).toBe('ok');
    expect(code(() => screenPhoneCall('chat:send', [{ sessionId: 's', text: 'hi', attachedPaths: ['/etc/passwd'] }]))).toBe('option-denied');
  });

  it('lets a phone send at the next step and interrupt, and checks what it sends', () => {
    expect(code(() => screenPhoneCall('chat:steer', ['s', 'look at the tests first']))).toBe('ok');
    expect(code(() => screenPhoneCall('chat:steer', ['', 'hi']))).toBe('value-invalid');
    expect(code(() => screenPhoneCall('chat:steer', ['s', '   ']))).toBe('value-invalid');
    expect(code(() => screenPhoneCall('chat:steer', ['s', 5]))).toBe('value-invalid');
    expect(code(() => screenPhoneCall('chat:interruptQueued', ['s', 0]))).toBe('ok');
    expect(code(() => screenPhoneCall('chat:interruptQueued', ['s', 1, { providerId: 'p', modelId: 'm' }]))).toBe('ok');
    expect(code(() => screenPhoneCall('chat:interruptQueued', ['s', -1]))).toBe('value-invalid');
    expect(code(() => screenPhoneCall('chat:interruptQueued', ['s', 1.5]))).toBe('value-invalid');
    expect(code(() => screenPhoneCall('chat:interruptQueued', ['s', 0, { providerId: 'p', yolo: true }]))).toBe('option-denied');
    expect(code(() => screenPhoneCall('chat:interruptQueued', ['s', 0, 'p']))).toBe('value-invalid');
  });

  it('answers chat:steer with the same view as session:get', () => {
    const messages = Array.from({ length: 400 }, (_, i) => ({ id: String(i), role: 'user', content: 'x'.repeat(9000) }));
    const view = redactPhoneResult('chat:steer', { id: 's', messages }) as { messages: unknown[] };
    expect(view).toEqual(redactPhoneResult('session:get', { id: 's', messages }));
    expect(view.messages.length).toBeLessThan(400);
  });

  it('lets an outbox id through on chat:send and chat:queue, only a short id', () => {
    const id = '6f1c2a9e-7b1d-4c35-9a52-2b8f0f6f8d11';
    expect(code(() => screenPhoneCall('chat:send', [{ sessionId: 's', text: 'hi', clientMessageId: id }]))).toBe('ok');
    expect(code(() => screenPhoneCall('chat:queue', ['s', { text: 'hi', clientMessageId: id }]))).toBe('ok');
    for (const bad of ['', 'x'.repeat(65), 'a b', 7, null, '../etc']) {
      expect(code(() => screenPhoneCall('chat:send', [{ sessionId: 's', text: 'hi', clientMessageId: bad }]))).toBe('value-invalid');
      expect(code(() => screenPhoneCall('chat:queue', ['s', { text: 'hi', clientMessageId: bad }]))).toBe('value-invalid');
    }
  });

  it('passes an allowed call through unchanged', async () => {
    const dispatch = vi.fn(() => ({ id: 's1' }));
    await expect(callFromPhone(dispatch, 'session:get', ['s1'])).resolves.toEqual({ id: 's1' });
    expect(dispatch).toHaveBeenCalledWith('session:get', ['s1']);
  });
});

describe('skills from a phone', () => {
  const RUNNABLE = [
    { name: 'review', description: 'Review the code', category: 'Code quality', source: 'builtin', template: 'Review this carefully.' },
    { name: 'tidy', description: 'Tidy up', category: 'Imported', source: 'claude', template: 'Use the "tidy" skill below. Its own files are in /Users/me/.claude/skills/tidy.\n\nSteps' },
  ];
  const host = () =>
    vi.fn((channel: string, args: unknown[]) => (channel === 'skills:runnable' ? RUNNABLE : { ok: channel, args }));

  it('lists the skills without templates or folders', async () => {
    const view = (await callFromPhone(host(), 'skills:runnable', [])) as Array<Record<string, unknown>>;
    expect(view).toEqual([
      { name: 'review', description: 'Review the code', category: 'Code quality', source: 'builtin' },
      { name: 'tidy', description: 'Tidy up', category: 'Imported', source: 'claude' },
    ]);
    expect(JSON.stringify(view)).not.toContain('/Users/me');
    expect(redactPhoneResult('skills:runnable', null)).toEqual([]);
  });

  it('lists the tools by name and what they do, without their schemas', () => {
    expect(redactPhoneResult('tools:list', [{ name: 'bash', description: 'Run a command', inputSchema: { type: 'object' } }])).toEqual([{ name: 'bash', description: 'Run a command' }]);
    expect(redactPhoneResult('tools:list', null)).toEqual([]);
    const fleet = { orgs: [{ orgId: 'o1', orgName: 'Nekko Labs', computers: [{ deviceId: 'd1', name: 'Studio Mac', os: 'macos', online: true, seenAt: 5, you: false, connect: { blob: 'x' }, runners: [{ label: 'nekko-cloud-mac', state: 'running', busy: 1, slots: 2, repos: ['a/b'] }] }] }] };
    expect(redactPhoneResult('fleet:runners', fleet)).toEqual({ orgs: [{ orgName: 'Nekko Labs', computers: [{ deviceId: 'd1', name: 'Studio Mac', os: 'macos', online: true, seenAt: 5, you: false, runners: [{ label: 'nekko-cloud-mac', state: 'running', busy: 1, slots: 2 }] }] }] });
    expect(redactPhoneResult('fleet:runners', null)).toEqual({ orgs: [] });
  });

  it('expands a skill turn on the computer, replacing what the phone sent as text', async () => {
    const dispatch = host();
    await callFromPhone(dispatch, 'chat:send', [
      { sessionId: 's1', providerId: 'p', modelId: 'm', text: 'ignored', skill: { name: 'review', input: ' this file ' } },
    ]);
    expect(dispatch).toHaveBeenLastCalledWith('chat:send', [
      { sessionId: 's1', providerId: 'p', modelId: 'm', text: 'Review this carefully.\n\nthis file', skill: { name: 'review', input: ' this file ' } },
    ]);
  });

  it('expands a queued skill turn the same way', async () => {
    const dispatch = host();
    await callFromPhone(dispatch, 'chat:queue', ['s1', { text: '', skill: { name: 'tidy', input: '' } }]);
    expect(dispatch).toHaveBeenLastCalledWith('chat:queue', ['s1', { text: RUNNABLE[1].template, skill: { name: 'tidy', input: '' } }]);
    await callFromPhone(dispatch, 'chat:queue', ['s1', 'plain']);
    expect(dispatch).toHaveBeenLastCalledWith('chat:queue', ['s1', 'plain']);
  });

  it('refuses an unknown or malformed skill, and queue fields a phone may not set', async () => {
    const dispatch = host();
    await expect(callFromPhone(dispatch, 'chat:send', [{ sessionId: 's1', text: 'x', skill: { name: 'goal', input: 'x' } }])).rejects.toThrow('skill-unknown');
    expect(dispatch).not.toHaveBeenCalledWith('chat:send', expect.anything());
    expect(code(() => screenPhoneCall('chat:send', [{ sessionId: 's', text: '', skill: 'review' }]))).toBe('value-invalid');
    expect(code(() => screenPhoneCall('chat:send', [{ sessionId: 's', text: '', skill: { name: 'review', input: 1 } }]))).toBe('value-invalid');
    expect(code(() => screenPhoneCall('chat:send', [{ sessionId: 's', text: '', skill: { name: 'review', template: 'x' } }]))).toBe('value-invalid');
    expect(code(() => screenPhoneCall('chat:queue', ['s', { text: 'x', attachedPaths: ['/etc'] }]))).toBe('option-denied');
    expect(code(() => screenPhoneCall('chat:queue', ['s', 5]))).toBe('value-invalid');
  });
});

describe('a chat as a phone receives it (session:get)', () => {
  const msg = (i: number, extra: Record<string, unknown> = {}) => ({ id: `m${i}`, role: 'assistant', content: `reply ${i}`, ...extra });

  it('keeps a small chat whole', () => {
    const s = { id: 's1', title: 'Hi', messages: [msg(1), msg(2)] };
    expect(phoneSessionView(s)).toEqual(s);
  });

  it('sends the newest messages and counts the rest', () => {
    const n = PHONE_SESSION_VIEW.messages;
    const s = { id: 's1', messages: Array.from({ length: n + 25 }, (_, i) => msg(i)) };
    const v = phoneSessionView(s) as { messages: { id: string }[]; omittedMessages: number };
    expect(v.messages).toHaveLength(n);
    expect(v.messages[0].id).toBe('m25');
    expect(v.messages.at(-1)?.id).toBe(`m${n + 24}`);
    expect(v.omittedMessages).toBe(25);
    expect(s.messages).toHaveLength(n + 25); // the computer's copy is untouched
  });

  it('drops tool images and cuts long tool output, saying so', () => {
    const big = 'x'.repeat(PHONE_SESSION_VIEW.textChars + 500);
    const s = {
      id: 's1',
      messages: [
        { id: 't1', role: 'tool', content: '', toolResult: { toolCallId: 'c1', output: big, images: [{ data: 'AAAA' }, { data: 'BBBB' }] } },
        { id: 't2', role: 'tool', content: '', toolResult: { toolCallId: 'c2', output: 'short', images: [] } },
      ],
    };
    const [a, b] = (phoneSessionView(s) as { messages: { toolResult: Record<string, unknown> }[] }).messages;
    expect(a.toolResult).toEqual({
      toolCallId: 'c1',
      output: 'x'.repeat(PHONE_SESSION_VIEW.textChars),
      outputChars: PHONE_SESSION_VIEW.textChars + 500,
      truncated: true,
      omittedImages: 2,
    });
    expect(b.toolResult).toEqual({ toolCallId: 'c2', output: 'short' });
  });

  it('cuts long string tool arguments, keeps the rest', () => {
    const big = 'y'.repeat(PHONE_SESSION_VIEW.textChars + 1);
    const s = { id: 's1', messages: [msg(1, { toolCalls: [{ id: 'c1', name: 'write_file', input: { path: 'a.txt', content: big, mode: 1 } }, { id: 'c2', name: 'bash', input: { command: 'ls' } }] })] };
    const [m] = (phoneSessionView(s) as { messages: { toolCalls: Record<string, unknown>[] }[] }).messages;
    expect(m.toolCalls[0]).toEqual({ id: 'c1', name: 'write_file', input: { path: 'a.txt', content: 'y'.repeat(PHONE_SESSION_VIEW.textChars), mode: 1 }, truncated: true });
    expect(m.toolCalls[1]).toEqual({ id: 'c2', name: 'bash', input: { command: 'ls' } });
  });

  it('never splits an emoji when cutting', () => {
    const n = PHONE_SESSION_VIEW.textChars;
    const out = 'z'.repeat(n - 1) + '😀' + 'tail';
    const s = { id: 's1', messages: [{ id: 't', role: 'tool', content: '', toolResult: { toolCallId: 'c', output: out } }] };
    const r = (phoneSessionView(s) as { messages: { toolResult: { output: string } }[] }).messages[0].toolResult.output;
    expect(r).toBe('z'.repeat(n - 1));
  });

  it('keeps the newest user photos as thumbnails, blanks the rest, never changes the count', () => {
    const { images: n, thumbChars } = PHONE_SESSION_VIEW;
    const small = 'data:image/jpeg;base64,AAAA';
    const msgs = Array.from({ length: n + 2 }, (_, i) => ({ id: `u${i}`, role: 'user', content: '', images: [small] }));
    msgs.push({ id: 'big', role: 'user', content: '', images: ['data:image/jpeg;base64,' + 'A'.repeat(thumbChars), 7 as unknown as string] });
    const v = phoneSessionView({ id: 's', messages: msgs }) as { messages: { images: string[] }[] };
    const last = v.messages.at(-1)!.images;
    expect(last).toEqual(['', '']); // too large, not a string
    expect(v.messages.at(-2)!.images).toEqual([small]);
    expect(v.messages[2].images).toEqual([small]);
    expect(v.messages[1].images).toEqual(['']); // past the newest `images`
    expect(v.messages[0].images).toEqual(['']);
    expect(msgs[0].images).toEqual([small]); // the computer's copy is untouched
  });

  it('thumbnails only the newest photos the phone will get, and callFromPhone uses it', async () => {
    const seen: string[] = [];
    const thumb = async (u: string) => { seen.push(u); return u === 'bad' ? Promise.reject(new Error('x')) : `t:${u}`; };
    const s = { id: 's', messages: [{ id: 'a', role: 'user', content: '', images: ['p1', 'bad'] }, { id: 'b', role: 'assistant', content: 'ok' }] };
    const out = await thumbnailPhoneImages(s, thumb) as { messages: { images?: string[] }[] };
    expect(out.messages[0].images).toEqual(['t:p1', '']);
    expect(seen).toEqual(['bad', 'p1']); // newest first
    expect(s.messages[0].images).toEqual(['p1', 'bad']);
    await expect(callFromPhone(() => s, 'session:get', ['s'], async () => 'data:image/jpeg;base64,T')).resolves.toMatchObject({
      messages: [{ images: ['data:image/jpeg;base64,T', 'data:image/jpeg;base64,T'] }, { content: 'ok' }],
    });
  });

  it('is what callFromPhone returns for session:get; other values pass through', async () => {
    const session = { id: 's1', messages: [{ id: 't', role: 'tool', content: '', toolResult: { toolCallId: 'c', output: 'ok', images: [{ data: 'A' }] } }] };
    await expect(callFromPhone(() => session, 'session:get', ['s1'])).resolves.toEqual({
      id: 's1',
      messages: [{ id: 't', role: 'tool', content: '', toolResult: { toolCallId: 'c', output: 'ok', omittedImages: 1 } }],
    });
    expect(phoneSessionView(null)).toBeNull();
    expect(phoneSessionView({ id: 's1' })).toEqual({ id: 's1' });
  });
});

describe('a clip from a phone (attachment:upload, #2777)', () => {
  const ok = ['s1', 'upload-1234', 'clip.mp4', 0, 10, 'AAAA'];
  const refused = (args: unknown[]) => {
    try { screenPhoneCall('attachment:upload', args); return null; } catch (e) { return (e as PhoneAccessError).detail; }
  };
  it('is an agent channel: the Change switch applies and it is logged', () => {
    expect(phoneChannelAllowed('attachment:upload')).toBe(true);
    expect(PHONE_AGENT_CHANNELS).toContain('attachment:upload');
    expect(phoneChannelAllowed('attachment:import')).toBe(false);
  });
  it('takes one ordered piece of at most 3 MiB toward a file of at most 50 MB', () => {
    expect(refused(ok)).toBeNull();
    expect(refused(ok.slice(0, 5))).toBe('upload arguments');
    expect(refused(['', ...ok.slice(1)])).toBe('chat id');
    expect(refused(['s1', 'short', ...ok.slice(2)])).toBe('upload id');
    expect(refused(['s1', 'upload/../x', ...ok.slice(2)])).toBe('upload id');
    for (const name of ['../a.mp4', 'a\\b.mp4', ' ', 'a\nb.mp4', 'x'.repeat(256)]) expect(refused(['s1', 'upload-1234', name, 0, 10, 'AAAA'])).toBe('file name');
    expect(refused(['s1', 'upload-1234', 'a.mp4', 0, PHONE_UPLOAD.maxBytes + 1, 'AAAA'])).toBe('size');
    expect(refused(['s1', 'upload-1234', 'a.mp4', 0, 0, 'AAAA'])).toBe('size');
    expect(refused(['s1', 'upload-1234', 'a.mp4', 10, 10, 'AAAA'])).toBe('offset');
    expect(refused(['s1', 'upload-1234', 'a.mp4', -1, 10, 'AAAA'])).toBe('offset');
    expect(refused(['s1', 'upload-1234', 'a.mp4', 0, 10, 'not base64!'])).toBe('chunk');
    expect(refused(['s1', 'upload-1234', 'a.mp4', 0, 10, 'A'.repeat((PHONE_UPLOAD.chunkBytes / 3) * 4 + 4)])).toBe('chunk');
    expect(refused(['s1', 'upload-1234', 'a.mp4', 0, 10, 'A'.repeat((PHONE_UPLOAD.chunkBytes / 3) * 4)])).toBeNull();
  });
  it('fits a frame the relay carries', () => {
    expect((PHONE_UPLOAD.chunkBytes / 3) * 4).toBeLessThan(PHONE_MAX_FRAME_BYTES);
  });
});

describe('session:truncate (#5593)', () => {
  it('cuts at a message a phone names, and sends nothing back', async () => {
    const seen: unknown[] = [];
    const host = (channel: string, args: unknown[]) => { seen.push([channel, args]); return { id: 's1', messages: [{ content: 'secret' }] }; };
    expect(await callFromPhone(host, 'session:truncate', ['s1', 'm1'])).toBeNull();
    expect(seen).toEqual([['session:truncate', ['s1', 'm1']]]);
    for (const args of [[], ['s1'], ['s1', null], ['s1', ''], ['s1', 0], ['', 'm1'], ['s1', 'm1', true]]) {
      await expect(callFromPhone(host, 'session:truncate', args), JSON.stringify(args)).rejects.toThrow('Not allowed');
    }
    expect(seen).toHaveLength(1);
  });
});

describe('session:page (#3439)', () => {
  const page = (messages: unknown[], omittedMessages = 0) => ({ id: 's1', title: 'T', messages, omittedMessages });

  it('is redacted as session:get is, and counts what does not fit', async () => {
    const tool = (i: number) => ({ id: `m${i}`, role: 'user', content: 'x'.repeat(400_000) });
    const out = await callFromPhone(() => page([tool(1), tool(2), tool(3)], 5), 'session:page', ['s1']) as { title: string; omittedMessages: number; messages: { id: string }[] };
    expect(out.messages.map((m) => m.id)).toEqual(['m2', 'm3']);
    expect(out).toMatchObject({ title: 'T', omittedMessages: 6 });
    const cut = await callFromPhone(() => page([{ id: 'a', toolResult: { output: 'y'.repeat(9000), images: ['p'] } }]), 'session:page', ['s1', 'b', 40]);
    expect(cut).toMatchObject({ messages: [{ toolResult: { truncated: true, outputChars: 9000, omittedImages: 1 } }] });
    expect(await callFromPhone(() => null, 'session:page', ['gone'])).toBeNull();
  });

  it('refuses arguments that are not a page', async () => {
    for (const args of [[], [''], ['s1', ''], ['s1', 4], ['s1', null, 0], ['s1', null, 1.5], ['s1', null, 40, true]]) {
      await expect(callFromPhone(() => page([]), 'session:page', args), JSON.stringify(args)).rejects.toThrow('Not allowed');
    }
  });
});

describe('a phone cannot turn on Gmail drafts and sending (#6107)', () => {
  it('has no way to start the sign-in or flip the switch', () => {
    // "Save drafts and send email" is added by `connectorAccount:begin` (access: compose) and switched by
    // `connectorAccount:update` (compose): both stay on the computer, whatever else a phone is let do.
    for (const channel of ['connectorAccount:begin', 'connectorAccount:update', 'connectorAccount:cancel', 'connectorAccount:remove']) {
      expect(phoneAlwaysDenied(channel), channel).toBe(true);
      expect(phoneChannelAllowed(channel), channel).toBe(false);
    }
  });
});
