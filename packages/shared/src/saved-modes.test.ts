import { describe, expect, it } from 'vitest';
import { STARTER_MODES, sameModeOptions, chatModelScope, defaultSavedMode, matchSavedMode, modePatchSkips, newSavedModeId, savedModes, sessionModeOptions, sessionPatchForMode, savedModeSummary, savedModeSummaryParts } from './saved-modes.js';

const starter = (id: string) => STARTER_MODES.find((m) => m.id === id)!;

describe('saved modes', () => {
  it('starts with the starter set and no default', () => {
    expect(savedModes(undefined)).toBe(STARTER_MODES);
    expect(defaultSavedMode({})).toBeUndefined();
    expect(defaultSavedMode({ defaultSavedModeId: 'local' })?.name).toBe('Local only');
    expect(STARTER_MODES.map((m) => m.name)).toEqual(['Cloud only', 'Fusion', 'Local only', 'Risky business']);
    expect(defaultSavedMode({ defaultSavedModeId: 'gone' })).toBeUndefined();
  });

  it('reads a chat the way the engine runs it', () => {
    expect(sessionModeOptions({ executionMode: 'sandbox', mode: 'yolo' })).toMatchObject({ executionMode: 'sandbox', mode: 'ask' });
    expect(sessionModeOptions({}, { defaultChatMode: 'yolo' })).toMatchObject({ executionMode: 'worktree', mode: 'yolo', approachSkills: [], offline: false, incognito: false });
    expect(sessionModeOptions({ disabledTools: ['grep', 'bash'] }).disabledTools).toEqual(['bash', 'grep']);
  });

  it('matches a chat to the mode that would produce it', () => {
    const plain = sessionModeOptions({ executionMode: 'worktree', mode: 'guardrails' }, { effort: 'low' });
    // A chat that pins nothing about its models is none of the model starters.
    expect(plain.models).toBeUndefined();
    expect(matchSavedMode(STARTER_MODES, plain)).toBeUndefined();
    expect(matchSavedMode(STARTER_MODES, sessionModeOptions({ executionMode: 'worktree', mode: 'guardrails', cloudOnly: true }))?.id).toBe('cloud');
    expect(matchSavedMode(STARTER_MODES, sessionModeOptions({ executionMode: 'worktree', mode: 'guardrails', autoModel: true, autoProviderSwitch: true }))?.id).toBe('fusion');
    expect(matchSavedMode(STARTER_MODES, sessionModeOptions({ executionMode: 'worktree', mode: 'guardrails', offline: true, toolApproach: 'code' }))?.id).toBe('local');
    expect(matchSavedMode(STARTER_MODES, sessionModeOptions({ executionMode: 'worktree', mode: 'ask', cloudOnly: true }))).toBeUndefined();
    // Effort pinned by a mode must match.
    const pinned = { id: 'p', name: 'P', icon: 'dial' as const, options: { ...starter('cloud').options, effort: 'high' as const } };
    const cloud = sessionModeOptions({ executionMode: 'worktree', mode: 'guardrails', cloudOnly: true }, { effort: 'low' });
    expect(matchSavedMode([pinned], cloud)).toBeUndefined();
    expect(matchSavedMode([pinned], { ...cloud, effort: 'high' })?.id).toBe('p');
  });

  it('runs Local only in code mode, and a mode that sets no approach leaves the chat\'s', () => {
    expect(starter('local').options.toolApproach).toBe('code');
    expect(STARTER_MODES.filter((m) => m.options.toolApproach).map((m) => m.id)).toEqual(['local']);
    // A chat that never chose records no approach (#4764): a mode saved from it
    // does not pin the tool list, which would turn code mode off on local models.
    expect(sessionModeOptions({})).not.toHaveProperty('toolApproach');
    expect(sessionModeOptions({ toolApproach: 'list' }).toolApproach).toBe('list');
    // An offline chat that never chose runs code mode on its local model, so it is in Local only;
    // one that chose the tool list has been changed from it.
    expect(matchSavedMode(STARTER_MODES, sessionModeOptions({ executionMode: 'worktree', mode: 'guardrails', offline: true }))?.id).toBe('local');
    expect(matchSavedMode(STARTER_MODES, sessionModeOptions({ executionMode: 'worktree', mode: 'guardrails', offline: true, toolApproach: 'list' }))).toBeUndefined();
    expect(sessionPatchForMode(starter('local').options, { cloudModel: false })).toMatchObject({ toolApproach: 'code', offline: true });
    expect(sessionPatchForMode(starter('cloud').options)).not.toHaveProperty('toolApproach');
    // Cloud only sets no approach, so a cloud chat in code mode is still in it.
    expect(matchSavedMode(STARTER_MODES, sessionModeOptions({ executionMode: 'worktree', mode: 'guardrails', cloudOnly: true, toolApproach: 'code' }))?.id).toBe('cloud');
    expect(savedModeSummary(starter('local').options)).toBe('worktree · local models · code mode');
  });

  it('reads where a chat\'s models run', () => {
    expect(chatModelScope({})).toBeUndefined();
    expect(chatModelScope({ autoModel: true })).toBeUndefined();
    expect(chatModelScope({ autoModel: true, autoProviderSwitch: true })).toBe('fusion');
    expect(chatModelScope({ cloudOnly: true, autoModel: true, autoProviderSwitch: true })).toBe('cloud');
    expect(chatModelScope({ offline: true, cloudOnly: true })).toBe('local');
  });

  it('matches a sandbox chat to Risky business on a cloud model too', () => {
    // The container has no network either way; a cloud model cannot go offline.
    const sandboxCloud = sessionModeOptions({ executionMode: 'sandbox', mode: 'yolo' });
    expect(sandboxCloud.offline).toBe(false);
    expect(matchSavedMode(STARTER_MODES, sandboxCloud)?.id).toBe('risky-business');
    expect(matchSavedMode(STARTER_MODES, sessionModeOptions({ executionMode: 'sandbox', offline: true }))?.id).toBe('risky-business');
    expect(matchSavedMode(STARTER_MODES, { ...sandboxCloud, incognito: true })).toBeUndefined();
  });

  it('puts the model scope in the patch, holding back what the chat\'s model cannot take', () => {
    expect(sessionPatchForMode(starter('cloud').options, { cloudModel: true })).toMatchObject({ cloudOnly: true, offline: false });
    expect(sessionPatchForMode(starter('cloud').options, { cloudModel: false })).not.toHaveProperty('cloudOnly');
    expect(sessionPatchForMode(starter('cloud').options)).toMatchObject({ cloudOnly: true });
    expect(sessionPatchForMode(starter('fusion').options, { cloudModel: false })).toMatchObject({ cloudOnly: false, offline: false, autoModel: true, autoProviderSwitch: true });
    expect(sessionPatchForMode(starter('local').options, { cloudModel: false })).toMatchObject({ cloudOnly: false, offline: true });
    expect(sessionPatchForMode(starter('local').options, { cloudModel: true })).not.toHaveProperty('offline');
    expect(sessionPatchForMode(starter('risky-business').options, { cloudModel: false })).toMatchObject({ executionMode: 'sandbox', mode: 'ask', offline: true });
    expect(sessionPatchForMode({ ...starter('cloud').options, models: undefined })).not.toHaveProperty('cloudOnly');

    expect(modePatchSkips(starter('local').options, { cloudModel: true })).toBe('offline');
    expect(modePatchSkips(starter('cloud').options, { cloudModel: false })).toBe('cloudOnly');
    expect(modePatchSkips(starter('risky-business').options, { cloudModel: true })).toBeUndefined();
    expect(modePatchSkips(starter('fusion').options, { cloudModel: false })).toBeUndefined();
  });

  it('turns a mode into a per-chat patch without taking a cloud model offline', () => {
    const offline = { ...starter('cloud').options, models: undefined, offline: true };
    expect(sessionPatchForMode(offline)).toMatchObject({ offline: true, gitIsolation: true, executionMode: 'worktree' });
    expect(sessionPatchForMode(offline, { cloudModel: true })).not.toHaveProperty('offline');
    expect(sessionPatchForMode(starter('cloud').options)).not.toHaveProperty('effort');
  });

  it('reads effort, MCP servers and connectors from the chat', () => {
    expect(sessionModeOptions({}, { effort: 'high' })).toMatchObject({ effort: 'high', disabledMcpServers: [], disabledConnectors: [] });
    expect(sessionModeOptions({ effort: 'low', disabledMcpServers: ['web', 'files'], disabledConnectors: ['slack'] }, { effort: 'high' }))
      .toMatchObject({ effort: 'low', disabledMcpServers: ['files', 'web'], disabledConnectors: ['slack'] });
  });

  it('matches MCP servers and connectors, and lets an older mode without them match any', () => {
    const mine = { id: 'mine', name: 'Mine', icon: 'sparkle' as const, options: { ...starter('cloud').options, disabledMcpServers: ['web'], disabledConnectors: [] } };
    const chat = sessionModeOptions({ executionMode: 'worktree', mode: 'guardrails', cloudOnly: true, disabledMcpServers: ['web'] });
    expect(matchSavedMode([mine], chat)?.id).toBe('mine');
    expect(matchSavedMode([mine], { ...chat, disabledMcpServers: [] })).toBeUndefined();
    expect(matchSavedMode([mine], { ...chat, disabledConnectors: ['slack'] })).toBeUndefined();
    // The starters leave servers and connectors as they are.
    expect(matchSavedMode(STARTER_MODES, { ...chat, disabledConnectors: ['slack'] })?.id).toBe('cloud');
  });

  it('puts effort, MCP servers and connectors in the patch only when the mode sets them', () => {
    const options = { ...starter('fusion').options, effort: 'high' as const, disabledMcpServers: ['web'], disabledConnectors: ['slack'] };
    expect(sessionPatchForMode(options)).toMatchObject({ effort: 'high', disabledMcpServers: ['web'], disabledConnectors: ['slack'] });
    const older = sessionPatchForMode(starter('cloud').options);
    expect(older).not.toHaveProperty('disabledMcpServers');
    expect(older).not.toHaveProperty('disabledConnectors');
  });

  it('carries memory and project rules, and lets an older mode without them match any', () => {
    expect(sessionModeOptions({})).toMatchObject({ memory: 'all', guidance: 'rules' });
    const chat = sessionModeOptions({ executionMode: 'worktree', mode: 'guardrails', cloudOnly: true, memory: 'project', guidance: 'root' });
    const focused = { id: 'focused', name: 'Focused', icon: 'dial' as const, options: { ...STARTER_MODES[0].options, memory: 'off' as const, guidance: 'root' as const } };
    expect(matchSavedMode([focused], chat)).toBeUndefined();
    expect(matchSavedMode([focused], { ...chat, memory: 'off' })?.id).toBe('focused');
    expect(matchSavedMode(STARTER_MODES, chat)?.id).toBe('cloud');
    expect(sessionPatchForMode(focused.options)).toMatchObject({ memory: 'off', guidance: 'root' });
    expect(sessionPatchForMode(STARTER_MODES[0].options)).not.toHaveProperty('memory');
    expect(savedModeSummary(focused.options)).toBe('worktree · cloud models · memory off · rules root');
    expect(savedModeSummaryParts({ ...focused.options, mode: 'yolo', effort: 'high' }).map((p) => `${p.key}:${p.value}`))
      .toEqual(['where:worktree', 'models:cloud', 'approvals:yolo', 'effort:high', 'memory:off', 'guidance:root']);
  });

  it('summarizes and names modes', () => {
    expect(STARTER_MODES.map((m) => savedModeSummary(m.options))).toEqual(['worktree · cloud models', 'worktree · local + cloud', 'worktree · local models · code mode', 'sandbox · always ask · no network']);
    expect(savedModeSummary({ ...starter('cloud').options, models: undefined, mode: 'yolo', offline: true, effort: 'high' })).toBe('worktree · no restrictions · offline · high');
    expect(newSavedModeId('Fusion', STARTER_MODES)).toBe('fusion-2');
    expect(newSavedModeId('  !!  ', [])).toBe('mode');
  });
});

describe('retired work modes in saved modes', () => {
  it('are not written by saved modes, and a mode without skills matches any', () => {
    expect(JSON.stringify(STARTER_MODES)).not.toContain('workMode');
    const chat = sessionModeOptions({ approachSkills: ['plan'] });
    expect(chat).not.toHaveProperty('workMode');
    expect(chat.approachSkills).toEqual(['plan']);
    const starter = STARTER_MODES[0].options;
    expect(sameModeOptions({ ...starter, approachSkills: undefined }, { ...chat, ...starter, approachSkills: ['plan'] })).toBe(true);
    expect(sameModeOptions({ ...chat, approachSkills: ['a', 'b'] }, { ...chat, approachSkills: ['b', 'a'] })).toBe(true);
    expect(sameModeOptions({ ...chat, approachSkills: ['a'] }, { ...chat, approachSkills: ['b'] })).toBe(false);
    expect(sessionPatchForMode({ ...starter, approachSkills: ['a'] })).toMatchObject({ approachSkills: ['a'] });
    expect(sessionPatchForMode(starter)).not.toHaveProperty('approachSkills');
    expect(sessionPatchForMode(starter)).not.toHaveProperty('workMode');
  });
});
