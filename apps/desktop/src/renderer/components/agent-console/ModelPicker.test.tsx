import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
vi.hoisted(() => { Object.assign(globalThis, { window: {}, localStorage: { getItem: () => null } }); });
vi.mock('../../store.js', async (original) => {
  const actual = await original<typeof import('../../store.js')>();
  return { ...actual, useStore: Object.assign((selector: (s: ReturnType<typeof actual.useStore.getState>) => unknown) => selector(actual.useStore.getState()), actual.useStore) };
});
const emails = vi.hoisted(() => ({ byToken: {} as Record<string, string> }));
vi.mock('../../accountEmails.js', async (orig) => ({ ...(await orig<typeof import('../../accountEmails.js')>()), useAccountEmails: () => emails.byToken }));
import { useStore } from '../../store.js';
import { ModelPicker } from './ModelPicker.js';
import type { ProviderConfig, SubscriptionLimits } from '@nekko-agent/shared';
const quota = vi.hoisted(() => ({ byToken: {} as Record<string, SubscriptionLimits>, answered: new Set<string>() }));
vi.mock('../../useLimits.js', () => ({ useProviderLimitsPortfolio: () => quota }));

describe('default model in the picker', () => {
  it('hides settings mutation controls in read-only mode', () => {
    const props = { expanded: true, open: true, providers: [{ id: 'p', kind: 'openai' as const, label: 'Provider', enabled: true, baseUrl: 'http://localhost' }], providerId: 'p', modelId: 'm', models: [{ id: 'm', providerId: 'p', name: 'Model' }], onOpenChange: () => {}, onProvider: () => {}, onModel: () => {} };
    expect(renderToStaticMarkup(<ModelPicker {...props} />)).toContain('Star Model');
    const out = renderToStaticMarkup(<ModelPicker {...props} readOnly />);
    expect(out).not.toContain('Star Model');
    expect(out).toContain('role="option"');
  });
  it('shows a missing default as disabled inside its real provider group', () => {
    const prev = useStore.getState().settings;
    useStore.setState({ settings: { ...prev, defaultProviderId: 'p', defaultModelId: 'missing' } as NonNullable<typeof prev> });
    try {
      const out = renderToStaticMarkup(<ModelPicker expanded open providers={[{id:'p',kind:'openai',label:'Provider',enabled:true,baseUrl:'http://localhost'}]} providerId="p" modelId="other" models={[{id:'other',providerId:'p',name:'Other model'}]} onOpenChange={() => {}} onProvider={() => {}} onModel={() => {}} />);
      expect(out).toContain('Default · unavailable');
      expect(out).toContain('disabled="" aria-disabled="true"');
      expect(out.indexOf('data-provider-heading="true">Provider')).toBeLessThan(out.indexOf('missing'));
      expect(out.indexOf('missing')).toBeLessThan(out.indexOf('Other model'));
    } finally { useStore.setState({settings:prev}); }
  });
  it('does not call a GPT Sol default unavailable before its provider catalog loads', () => {
    const prev = useStore.getState().settings;
    useStore.setState({ settings: { ...prev, defaultProviderId: 'chatgpt', defaultModelId: 'gpt-6.1-sol' } as NonNullable<typeof prev> });
    try {
      const out = renderToStaticMarkup(<ModelPicker expanded open providers={[{id:'chatgpt',kind:'chatgpt',label:'ChatGPT',enabled:true,baseUrl:'http://localhost'}]} providerId={null} modelId={null} models={[]} onOpenChange={() => {}} onProvider={() => {}} onModel={() => {}} />);
      expect(out).toContain('Default · loading…');
      expect(out).not.toContain('Default · unavailable');
    } finally { useStore.setState({settings:prev}); }
  });
  it('identifies an available default without duplicating its row', () => {
    const prev = useStore.getState().settings;
    useStore.setState({ settings: { ...prev, defaultProviderId: 'p', defaultModelId: 'other' } as NonNullable<typeof prev> });
    try {
      const out = renderToStaticMarkup(<ModelPicker expanded open providers={[{id:'p',kind:'openai',label:'Provider',enabled:true,baseUrl:'http://localhost'}]} providerId="p" modelId="other" models={[{id:'other',providerId:'p',name:'Other model'}]} onOpenChange={() => {}} onProvider={() => {}} onModel={() => {}} recent={['p::other']} />);
      expect(out).toContain('>Default<');
      expect(out.match(/role="option"/g)).toHaveLength(1);
      expect(out.indexOf('data-provider-heading="true">Provider')).toBeLessThan(out.indexOf('>Default<'));
      expect(out).not.toContain('>Recent<');
    } finally { useStore.setState({settings:prev}); }
  });
});

describe('cloud and local columns', () => {
  const providers = [
    { id: 'local', kind: 'llamacpp' as const, label: 'Local engine', enabled: true, baseUrl: '' },
    { id: 'cloud', kind: 'openai' as const, label: 'Cloud API', enabled: true, baseUrl: '' },
  ];
  const props = { expanded: true, open: true, providers, providerId: 'local', modelId: 'm', models: [{ id: 'm', providerId: 'local', name: 'Local model' }], onOpenChange: () => {}, onProvider: () => {}, onModel: () => {} };
  it('puts cloud first regardless of provider order, with separate scroll containers', () => {
    const out = renderToStaticMarkup(<ModelPicker {...props} />);
    expect(out).toContain('data-model-columns="2"');
    expect(out.indexOf('data-model-column="cloud"')).toBeLessThan(out.indexOf('data-model-column="local"'));
    expect(out).toMatch(/overflow-y-auto overscroll-contain px-1" data-model-scroll="cloud"/);
    expect(out).toMatch(/overflow-y-auto overscroll-contain px-1" data-model-scroll="local"/);
    expect(out).toContain('</svg>Cloud</h3>');
    expect(out).toContain('</svg>Local</h3>');
  });
  it('puts a decorative cloud or laptop glyph before each column header (#2482)', () => {
    const out = renderToStaticMarkup(<ModelPicker {...props} />);
    const headers = [...out.matchAll(/<h3[^>]*>(.*?)<\/h3>/g)].map((m) => m[1]).filter((h) => /(Cloud|Local)$/.test(h));
    expect(headers).toHaveLength(2);
    for (const h of headers) {
      expect(h).toMatch(/^<svg[^>]*aria-hidden="true"/);
      // The header's text stays just its label, so screen readers hear "Cloud" and "Local".
      expect(h.replace(/<svg[\s\S]*?<\/svg>/, '')).toMatch(/^(Cloud|Local)$/);
    }
    // The two headers carry different glyphs (the source filter, shown while searching, uses the same ones).
    const glyph = (label: string) => {
      const end = out.indexOf(`</svg>${label}</h3>`);
      return out.slice(out.lastIndexOf('<svg', end), end);
    };
    expect(glyph('Cloud')).not.toBe(glyph('Local'));
  });
  it('uses one column after provider filtering', () => {
    const out = renderToStaticMarkup(<ModelPicker {...props} filterProviders={(p) => p.id === 'local'} />);
    expect(out).toContain('data-model-columns="1"');
    expect(out).not.toContain('data-model-column="cloud"');
  });
});

describe('local models and provider headings', () => {
  it('shows a local model by its short name without the file path, under an ink provider heading', () => {
    const providers = [{ id: 'eng', kind: 'llamacpp' as const, label: 'Nekko Agent engine', enabled: true, baseUrl: 'http://127.0.0.1:11500/v1' }];
    const models = [
      { id: 'lmstudio/lmstudio-community/Qwen3-8B-GGUF/Qwen3-8B-Q4_K_M', providerId: 'eng', name: 'Qwen3 8B', details: { path: 'D:/models/Qwen3-8B-Q4_K_M.gguf' } },
      // An older engine that sent no name: the id's last segment is the name.
      { id: 'lmstudio/lmstudio-community/Muse-Glimmer-30B', providerId: 'eng', name: 'lmstudio/lmstudio-community/Muse-Glimmer-30B' },
    ];
    const out = renderToStaticMarkup(<ModelPicker expanded open providers={providers} providerId="eng" modelId={null} models={models} onOpenChange={() => {}} onProvider={() => {}} onModel={() => {}} />);
    expect(out).toContain('data-model-name="true">Qwen3 8B<');
    expect(out).not.toContain('D:/models/Qwen3-8B-Q4_K_M.gguf');
    expect(out).toContain('data-model-name="true">Muse-Glimmer-30B<');
    expect(out).not.toContain('>lmstudio/lmstudio-community</span>');
    expect(out).toContain('aria-label="Model details: Qwen3 8B"');
    expect(out).not.toContain('data-model-name="true">lmstudio/');
    expect(out).toMatch(/text-sm font-semibold text-ink"><span data-provider-heading="true">Nekko Agent engine/);
  });
  it('offers configuration only for the writable Model Server on this computer', () => {
    const picker = (id: string, readOnly = false) => renderToStaticMarkup(<ModelPicker expanded open readOnly={readOnly}
      providers={[{ id, kind: 'llamacpp', label: 'Model Server', enabled: true, baseUrl: '' }]}
      providerId={id} modelId={null} models={[{ id: 'same-id', providerId: id, name: 'Local model' }]}
      onOpenChange={() => {}} onProvider={() => {}} onModel={() => {}} />);
    const out = picker('nekko-engine');
    expect(out).toContain('aria-label="Configure: Local model"');
    expect(out).toMatch(/<\/button><button[^>]+data-configure-model/);
    expect(out).not.toContain('data-engine-load-drawer');
    expect(picker('nekko-engine', true)).not.toContain('data-configure-model');
    expect(picker('@away:nekko-engine')).not.toContain('data-configure-model');
    expect(picker('other')).not.toContain('data-configure-model');
  });
  it('lists a connected computer’s Model Server under Local, name first', () => {
    // An openai-compat provider on loopback: only computerId says it is someone's machine, not a cloud.
    const providers = [
      { id: 'cc', kind: 'claude-code' as const, label: 'Claude subscription', enabled: true, baseUrl: '' },
      { id: 'computer:win', kind: 'openai-compat' as const, label: 'studio-pc Model Server', enabled: true, baseUrl: 'http://127.0.0.1:5000/win/v1', computerId: 'win' },
    ];
    const path = 'C:\\Users\\alex\\.nekko\\nekko-agent\\models\\Qwen3-8B-Q4_K_M.gguf';
    const models = [{ id: path, providerId: 'computer:win', name: 'Qwen3-8B-Q4_K_M', details: { path } }];
    // No local provider here, so the connected computer's models still list.
    const out = renderToStaticMarkup(<ModelPicker expanded open providers={providers} providerId="computer:win" modelId={null} models={models} onOpenChange={() => {}} onProvider={() => {}} onModel={() => {}} />);
    const local = out.slice(out.indexOf('data-model-column="local"'));
    expect(out).toContain('data-model-column="local"');
    expect(local).toContain('studio-pc Model Server');
    expect(out.slice(0, out.indexOf('data-model-column="local"'))).not.toContain('studio-pc Model Server');
    expect(local).toContain('data-model-name="true">Qwen3-8B-Q4_K_M<');
    expect(local).not.toContain(path);
  });
  it('hides another computer\u2019s Model Server models when this machine runs its own Model Server', () => {
    const providers = [
      { id: 'local', kind: 'llamacpp' as const, label: 'Nekko Agent engine', enabled: true, baseUrl: 'http://127.0.0.1:11500/v1' },
      { id: 'computer:win', kind: 'openai-compat' as const, label: 'studio-pc Model Server', enabled: true, baseUrl: 'http://127.0.0.1:5000/win/v1', computerId: 'win' },
    ];
    const out = renderToStaticMarkup(<ModelPicker expanded open providers={providers} providerId="local" modelId={null} models={[{ id: 'local-model', providerId: 'local', name: 'Local model' }]} onOpenChange={() => {}} onProvider={() => {}} onModel={() => {}} />);
    expect(out).toContain('Local model');
    expect(out).not.toContain('studio-pc Model Server');
  });
  it('lists a connected computer\u2019s Model Server when this machine has none of its own', () => {
    const providers = [
      { id: 'cloud', kind: 'openai' as const, label: 'Cloud API', enabled: true, baseUrl: '' },
      { id: 'computer:win', kind: 'openai-compat' as const, label: 'studio-pc Model Server', enabled: true, baseUrl: 'http://127.0.0.1:5000/win/v1', computerId: 'win' },
    ];
    const out = renderToStaticMarkup(<ModelPicker expanded open providers={providers} providerId="cloud" modelId={null} models={[{ id: 'c', providerId: 'cloud', name: 'Cloud model' }]} onOpenChange={() => {}} onProvider={() => {}} onModel={() => {}} />);
    expect(out).toContain('studio-pc Model Server');
  });
  it('keeps a cloud id with a slash as its name and price line', () => {
    const providers = [{ id: 'or', kind: 'openrouter' as const, label: 'OpenRouter', enabled: true, baseUrl: 'https://openrouter.ai/api/v1' }];
    const out = renderToStaticMarkup(<ModelPicker expanded open providers={providers} providerId="or" modelId={null} models={[{ id: 'meta/llama', providerId: 'or', name: 'meta/llama' }]} onOpenChange={() => {}} onProvider={() => {}} onModel={() => {}} />);
    expect(out).toContain('data-model-name="true">meta/llama<');
  });
});

describe('draft models in the picker', () => {
  it('shows a base\u2019s draft pairing on the base\u2019s row and hides the draft\u2019s own row', () => {
    const providers = [{ id: 'eng', kind: 'llamacpp' as const, label: 'Nekko Agent engine', enabled: true, baseUrl: 'http://127.0.0.1:11500/v1' }];
    const base = { id: 'qwen4-35b', providerId: 'eng', name: 'Qwen4-35B-A3B', details: { path: 'C:/models/Qwen4-35B.gguf' }, config: { draftModelId: 'dflash2', contextTokens: 32768 } };
    const draft = { id: 'dflash2', providerId: 'eng', name: 'Qwen4-35B-A3B-DFlash2', details: { path: 'C:/models/DFlash2.gguf' } };
    const out = renderToStaticMarkup(<ModelPicker expanded open providers={providers} providerId="eng" modelId={null} models={[base, draft]} onOpenChange={() => {}} onProvider={() => {}} onModel={() => {}} />);
    expect(out).toContain('data-model-name="true">Qwen4-35B-A3B<');
    expect(out).toContain('Draft: Qwen4-35B-A3B-DFlash2');
    // The draft is not a row of its own: it is the base\u2019s configuration.
    expect(out).not.toContain('data-model-name="true">Qwen4-35B-A3B-DFlash2<');
  });
});

describe('account emails in the picker', () => {
  it('names the signed-in account next to the provider, in its own case', () => {
    emails.byToken = { 'claude:a': 'Davide@Example.com' };
    try {
      const providers = [{ id: 'a', kind: 'anthropic' as const, label: 'Claude API', enabled: true, baseUrl: '', auth: 'subscription' as const, tokenKey: 'claude:a' }];
      const out = renderToStaticMarkup(<ModelPicker expanded open providers={providers} providerId="a" modelId="m" models={[{ id: 'm', providerId: 'a', name: 'Claude Opus' }]} onOpenChange={() => {}} onProvider={() => {}} onModel={() => {}} />);
      // One account: the family is the heading; the account and its email are the meta.
      expect(out).toContain('data-provider-heading="true">Claude</span>');
      expect(out).toContain('data-account-email="true" title="Anthropic · API · Davide@Example.com">Anthropic · API · Davide@Example.com</span>');
      const chip = renderToStaticMarkup(<ModelPicker open={false} providers={providers} providerId="a" modelId="m" models={[{ id: 'm', providerId: 'a', name: 'Claude Opus' }]} onOpenChange={() => {}} onProvider={() => {}} onModel={() => {}} />);
      expect(chip).toContain('Model: Claude Opus · Claude · Davide@Example.com');
      expect(chip).toContain('class="ctl-menu lifted-chip max-w-full"');
       expect(chip).not.toContain('data-model-chip-account');
    } finally { emails.byToken = {}; }
  });
});

describe('subscription model version labels', () => {
  it('names the resolved Claude version in the selected alias row without renaming other aliases', () => {
    const out = renderToStaticMarkup(<ModelPicker expanded open providers={[{ id: 'cc', kind: 'claude-code', label: 'Claude Agent', baseUrl: '', enabled: true }]} providerId="cc" modelId="opus" resolvedModelId="claude-opus-5-5" models={[{ id: 'opus', providerId: 'cc', name: 'Claude Opus' }, { id: 'sonnet', providerId: 'cc', name: 'Claude Sonnet' }]} onOpenChange={() => {}} onProvider={() => {}} onModel={() => {}} />);
    expect(out).toContain('Claude Opus (Opus 5.5)');
    expect(out).toContain('Currently Opus 5.5');
    expect(out).toContain('Claude Code chooses the version when the chat starts');
  });
});

describe('model chip name priority', () => {
  it('drops the maker from the chip, so it reads the model and version only', () => {
    const chip = (name: string) => renderToStaticMarkup(<ModelPicker open={false} providers={[{ id: 'p', kind: 'anthropic', label: 'Claude', enabled: true, baseUrl: '' }]} providerId="p" modelId="m" models={[{ id: 'm', providerId: 'p', name }]} onOpenChange={() => {}} onProvider={() => {}} onModel={() => {}} />);
    expect(chip('Claude Opus 5.5')).toContain('data-model-chip-name="true">Opus 5.5</span>');
    expect(chip('Claude Opus 5.5')).toContain('title="Model: Claude Opus 5.5');
    expect(chip('GPT-5.1')).toContain('data-model-chip-name="true">GPT-5.1</span>');
  });
  it('names a saved model its list has not delivered yet instead of No model', () => {
    const out = renderToStaticMarkup(<ModelPicker open={false} providers={[{ id: 'or', kind: 'openrouter', label: 'OpenRouter', enabled: true, baseUrl: 'http://localhost' }]} providerId="or" modelId="x-ai/grok-5" models={[]} onOpenChange={() => {}} onProvider={() => {}} onModel={() => {}} />);
    expect(out).toContain('x-ai/grok-5');
    expect(out).not.toContain('No model');
  });
  it('keeps the model name on one line and puts the complete name in the tooltip', () => {
    const out = renderToStaticMarkup(<ModelPicker open={false} providers={[{id:'p',kind:'anthropic',label:'Claude API very long account',enabled:true,baseUrl:''}]} providerId="p" modelId="m" models={[{id:'m',providerId:'p',name:'Claude Opus 4.6'}]} onOpenChange={() => {}} onProvider={() => {}} onModel={() => {}} />);
    expect(out).toContain('min-w-0 truncate text-left');
    expect(out).not.toContain('whitespace-normal');
    expect(out).toContain('title="Model: Claude Opus 4.6');
    expect(out).toContain('data-model-chip-name="true">Opus 4.6</span>');
    expect(out).toContain('ctl-caret shrink-0');
    expect(out).not.toContain('ctl-menu-label');
  });
});

it('keeps the source filter out of sight until there is a search term (#4527)', () => {
  const html = renderToStaticMarkup(<ModelPicker expanded open providers={[]} providerId={null} modelId={null} models={[]} onOpenChange={() => {}} onProvider={() => {}} onModel={() => {}} />);
  expect(html).toContain('aria-label="Filter models"');
  expect(html).not.toContain('aria-label="Model source"');
  expect(html).not.toContain('</svg>Fusion</button>');
});

describe('Fusion as the third column (#4527)', () => {
  const two = [
    { id: 'cloud', kind: 'openai' as const, label: 'Cloud', enabled: true, baseUrl: 'https://api.example' },
    { id: 'local', kind: 'ollama' as const, label: 'Ollama', enabled: true, baseUrl: 'http://127.0.0.1:11434' },
  ];
  const props = { expanded: true, open: true, providers: two, providerId: 'cloud', modelId: 'm', models: [{ id: 'm', providerId: 'cloud', name: 'Model' }, { id: 'n', providerId: 'cloud', name: 'Other' }], onOpenChange: () => {}, onProvider: () => {}, onModel: () => {} };
  it('offers no Auto row', () => {
    const out = renderToStaticMarkup(<ModelPicker {...props} fusion={() => <div>Fusion column</div>} />);
    expect(out).not.toContain('Auto · this provider');
    expect(out).not.toContain('Picks models without changing provider');
  });
  it('draws Fusion as a third column beside Cloud and Local, given what the picker listed', () => {
    let seen: string[] = [];
    const out = renderToStaticMarkup(<ModelPicker {...props} fusion={(catalog) => { seen = catalog.map((c) => `${c.provider.id}:${c.models.length}`); return <div data-test-fusion>Fusion column</div>; }} />);
    expect(out).toContain('data-model-layout="three"');
    expect(out).toContain('data-model-columns="3"');
    expect(out.indexOf('data-test-fusion')).toBeGreaterThan(out.indexOf('data-model-column="local"'));
    expect(seen).toEqual(['cloud:2', 'local:0']);
  });
  it('leaves the Fusion column out where routing is not offered', () => {
    expect(renderToStaticMarkup(<ModelPicker {...props} allowAuto={false} fusion={() => <div data-test-fusion />} />)).not.toContain('data-test-fusion');
  });
  it('names a routed chat Auto, and an old Auto chat Auto on its own provider', () => {
    const chip = (extra: object) => renderToStaticMarkup(<ModelPicker {...props} expanded={false} open={false} modelId="__auto__" {...extra} />);
    expect(chip({ fusionActive: true })).toContain('data-model-chip-name="true">Auto</span>');
    expect(chip({ fusionOnly: 'Cloud' })).toContain('data-model-chip-name="true">Auto · Cloud only</span>');
    expect(chip({ fusionOnly: 'Cloud' })).toContain('data-gf-icon="atom"');
    expect(chip({ fusionOnly: 'Cloud' })).not.toContain('Fusion ·');
  });
  it('names the model that answers next while Fusion chooses, and only then', () => {
    const id = props.models[0]!.id;
    const fusionNext = { providerId: props.providerId!, modelId: id, name: props.models[0]!.name, reason: 'balanced: quick task.' };
    const render = (modelId: string, expanded: boolean) => renderToStaticMarkup(<ModelPicker {...props} expanded={expanded} open={expanded} modelId={modelId} fusionActive fusionNext={fusionNext} />);
    expect(render('__auto__', false)).toMatch(/data-model-chip-name="true">Auto → [^<]+</);
    expect(render('__auto__', false)).toContain('balanced: quick task.');
    const list = render('__auto__', true);
    expect(list).toContain('data-fusion-next');
    expect(list).toContain('Next reply');
    // A marked row is not a picked one.
    expect(list).not.toContain('aria-selected="true"');
    // With a model picked inside Fusion the chip names that one and no row is marked.
    expect(render(id, true)).not.toContain('data-fusion-next');
    expect(render(id, false)).not.toContain('→');
  });
});

describe('account switcher', () => {
  const gpt = (id: string, tokenKey: string) => ({ id, kind: 'chatgpt' as const, label: 'ChatGPT', enabled: true, baseUrl: 'http://localhost', auth: 'subscription' as const, tokenKey });
  const base = { expanded: true, open: true, modelId: 'gpt-6', models: [{ id: 'gpt-6', providerId: 'a', name: 'GPT 6' }], onOpenChange: () => {}, onProvider: () => {}, onModel: () => {} };
  it('lists each account of the family as a tab, told apart by email when their names match', () => {
    emails.byToken = { 'chatgpt:a': 'me@home.example', 'chatgpt:b': 'me@work.example' };
    try {
      const out = renderToStaticMarkup(<ModelPicker {...base} providers={[gpt('a', 'chatgpt:a'), gpt('b', 'chatgpt:b')]} providerId="a" />);
      expect(out).toContain('data-account-switcher');
      expect(out).toContain('role="radio" aria-checked="true" title="me@home.example · Subscription (this chat)"');
      expect(out).toContain('role="radio" aria-checked="false" title="me@work.example · Subscription: show its models"');
      expect(out).toContain('aria-label="This chat"');
      // The chip names the account too, since the family has two.
      const chip = renderToStaticMarkup(<ModelPicker {...base} expanded={false} open={false} providers={[gpt('a', 'chatgpt:a'), gpt('b', 'chatgpt:b')]} providerId="a" />);
      expect(chip).toContain('data-model-chip-account="true">me@home.example</span>');
    } finally { emails.byToken = {}; }
  });
  it('shows no switcher with a single account', () => {
    const out = renderToStaticMarkup(<ModelPicker {...base} providers={[gpt('a', 'chatgpt:a')]} providerId="a" />);
    expect(out).not.toContain('data-account-switcher');
  });
  it('says a Claude Agent switch starts a new Claude Code conversation', () => {
    const cc = (id: string, label: string, account?: string) => ({ id, kind: 'claude-code' as const, label, enabled: true, baseUrl: '', ...(account ? { claudeCode: { account } } : {}) });
    const out = renderToStaticMarkup(<ModelPicker {...base} modelId="opus" models={[{ id: 'opus', providerId: 'cc', name: 'Opus' }]} providers={[cc('cc', 'Claude Agent'), cc('ccw', 'Claude Agent · Work', 'work')]} providerId="cc" />);
    expect(out).toContain('<span class="min-w-0 truncate">Work</span>');
    expect(out).toContain('<span class="min-w-0 truncate">Subscription</span>');
    expect(out).toContain('new Claude Code conversation');
  });
});

describe('account-scoped provider usage', () => {
  const snapshot: SubscriptionLimits = { updatedAt: Date.now(), staleAfterMs: 60000, windows: [{ id: 'session', label: '5 hours', scope: 'session', usedPercent: 72, status: 'allowed', resetAt: Date.now() + 60000 }] };
  const render = (provider: ProviderConfig) => renderToStaticMarkup(<ModelPicker expanded open={false} providers={[provider]} providerId={provider.id} modelId="m" models={[{ id: 'm', name: 'Model', providerId: provider.id }]} onOpenChange={() => {}} onProvider={() => {}} onModel={() => {}} />);
  it.each([
    [{ id: 'gpt', kind: 'chatgpt', auth: 'subscription', tokenKey: 'account:work' }, 'account:work'],
    [{ id: 'cc', kind: 'claude-code' }, 'claude-code:cc'],
    [{ id: 'or', kind: 'openrouter', apiKey: 'fixture' }, 'provider:or'],
  ] as const)('reads the canonical account key for %s', (fields, key) => {
    quota.byToken = { [key]: snapshot };
    try {
      expect(render({ ...fields, label: 'Provider', baseUrl: '', enabled: true } as ProviderConfig)).toContain('72% used');
      quota.byToken = { 'another-account': snapshot };
      expect(render({ ...fields, label: 'Provider', baseUrl: '', enabled: true } as ProviderConfig)).not.toContain('72% used');
    } finally { quota.byToken = {}; }
  });
  it('retains the meter when the only model is pinned as default', () => {
    const prev = useStore.getState().settings;
    useStore.setState({ settings: { ...prev, defaultProviderId: 'cc', defaultModelId: 'm' } as NonNullable<typeof prev> });
    quota.byToken = { 'claude-code:cc': snapshot };
    try {
      const out = render({ id: 'cc', kind: 'claude-code', label: 'Claude', baseUrl: '', enabled: true });
      expect(out).toContain('72% used');
      expect(out.match(/role="option"/g)).toHaveLength(1);
    } finally { quota.byToken = {}; useStore.setState({ settings: prev }); }
  });
  it('does not fabricate quota for local and unsupported API providers', () => {
    for (const kind of ['ollama', 'openai'] as const) {
      const out = render({ id: 'local', kind, label: 'Provider', baseUrl: '', enabled: true });
      expect(out).not.toContain('role="meter"');
      expect(out).not.toContain('Reading usage');
    }
  });
});

describe('provider membership alongside shortcuts', () => {
  it.each([true, false])('keeps a non-starred Recent model under OpenAI (selected: %s)', (selected) => {
    const provider: ProviderConfig = { id: 'fixture-openai', kind: 'openai', label: 'OpenAI', baseUrl: '', enabled: true };
    const models = ['gpt-6.3', 'gpt-6.4'].map((id) => ({ id, providerId: provider.id, name: id.toUpperCase() }));
    const html = renderToStaticMarkup(<ModelPicker expanded open providers={[provider]} providerId={provider.id}
      modelId={models[selected ? 0 : 1].id} models={models} recent={[`${provider.id}::gpt-6.3`]}
      onOpenChange={() => {}} onProvider={() => {}} onModel={() => {}} />);
    const providerStart = html.indexOf('data-provider-group="openai"');
    expect(providerStart).toBeGreaterThan(0);
    expect(html.slice(0, providerStart)).toContain('data-model-name="true">GPT-6.3<');
    expect(html.slice(providerStart)).toContain('data-model-name="true">GPT-6.3<');
  });
});

describe('starred provider rows', () => {
  it.each(['starred', 'recent', 'default'])('keeps a %s favorite in its provider group too', (pin) => {
    const prev = useStore.getState().settings;
    useStore.setState({ settings: { ...prev, favoriteModels: ['p::m'], defaultProviderId: pin === 'default' ? 'p' : undefined, defaultModelId: pin === 'default' ? 'm' : undefined } as NonNullable<typeof prev> });
    try {
      const html = renderToStaticMarkup(<ModelPicker expanded open providers={[{ id: 'p', kind: 'openai', label: 'Provider', enabled: true, baseUrl: '' }]} providerId='p' modelId='m' models={[{ id: 'm', providerId: 'p', name: 'Favorite' }]} recent={pin === 'recent' ? ['p::m'] : []} onOpenChange={() => {}} onProvider={() => {}} onModel={() => {}} />);
      // The default is shown once, highlighted in its own provider group (#1687), so it has no pinned copy.
      const copies = pin === 'default' ? 1 : 2;
      expect(html.match(/role="option"/g)).toHaveLength(copies);
      expect(html).toContain('data-provider-heading="true">OpenAI');
      expect(html.match(/data-model-name="true">Favorite</g)).toHaveLength(copies);
    } finally { useStore.setState({ settings: prev }); }
  });
});

describe('agent apps', () => {
  const opencode: ProviderConfig = { id: 'acp-opencode', kind: 'acp-agent', label: 'OpenCode', baseUrl: '', enabled: true, acpAgent: { appId: 'opencode' } };
  const hermes: ProviderConfig = { id: 'acp-hermes', kind: 'acp-agent', label: 'Hermes Agent', baseUrl: '', enabled: true, acpAgent: { appId: 'hermes' } };
  const cloud: ProviderConfig = { id: 'cloud', kind: 'openai', label: 'Cloud API', enabled: true, baseUrl: '' };
  const models = [{ id: 'default', providerId: 'acp-opencode', name: 'OpenCode' }];
  const props = { expanded: true, open: true, providerId: 'acp-opencode', modelId: 'default', models, onOpenChange: () => {}, onProvider: () => {}, onModel: () => {} };
  it('are not models: the picker lists none of them', () => {
    const out = renderToStaticMarkup(<ModelPicker {...props} providerId="cloud" modelId={null} models={[]} providers={[cloud, opencode, hermes]} />);
    expect(out).not.toContain('data-model-column="agent-apps"');
    expect(out).not.toContain('data-provider-heading="true">Agent apps<');
    expect(out).not.toContain('data-model-name="true">OpenCode<');
    expect(out).not.toContain('data-model-name="true">Hermes Agent<');
    expect(out).toContain('data-model-columns="1"');
  });
  it('lists a subscription app (Antigravity CLI) under its plan, and still hides the others', () => {
    const agy: ProviderConfig = { id: 'acp-antigravity', kind: 'acp-agent', label: 'Antigravity CLI', baseUrl: '', enabled: true, acpAgent: { appId: 'antigravity' } };
    const out = renderToStaticMarkup(<ModelPicker {...props} providerId="acp-antigravity" models={[{ id: 'default', providerId: 'acp-antigravity', name: 'Antigravity CLI' }]} providers={[cloud, opencode, agy]} />);
    expect(out).toContain('data-provider-heading="true">Google AI plan<');
    expect(out).toContain('data-model-name="true">Antigravity CLI<');
    expect(out).not.toContain('data-model-name="true">OpenCode<');
  });
  it('still names the app on the chip of a chat already running on one', () => {
    const out = renderToStaticMarkup(<ModelPicker {...props} expanded={false} open={false} providers={[opencode]} />);
    expect(out).toMatch(/data-model-chip-name="true">OpenCode</);
  });
});

describe('provider curation', () => {
  it('collapses older releases, keeps pinned rows, and gives Fusion the original catalog', () => {
    const prev = useStore.getState().settings;
    useStore.setState({ settings: { ...prev, favoriteModels: ['p::claude-sonnet-4-5'], defaultProviderId: 'p', defaultModelId: 'claude-haiku-4-5' } as NonNullable<typeof prev> });
    const provider: ProviderConfig = { id: 'p', kind: 'anthropic', label: 'Claude API', baseUrl: '', enabled: true };
    const models = [
      ['claude-opus-4-5', 'Active Opus'], ['claude-opus-5-5', 'Current Opus'], ['claude-opus-4-6', 'Hidden Opus'],
      ['claude-haiku-4-5', 'Default Haiku'], ['claude-haiku-5-5', 'Current Haiku'],
      ['claude-sonnet-4-5', 'Starred Sonnet'], ['claude-sonnet-4-6', 'Recent Sonnet'], ['claude-sonnet-5-5', 'Current Sonnet'],
    ].map(([id, name]) => ({ providerId: 'p', id, name }));
    const fusion = vi.fn(() => null);
    try {
      const out = renderToStaticMarkup(<ModelPicker expanded open providers={[provider]} providerId="p" modelId="claude-opus-4-5" models={models} recent={['p::claude-sonnet-4-6']} fusion={fusion} onOpenChange={() => {}} onProvider={() => {}} onModel={() => {}} />);
      expect(out).toContain('aria-expanded="false" data-model-show-more="true"');
      expect(out).toContain('Show more (1)');
      expect(out).not.toContain('Hidden Opus');
      for (const { name } of models.filter((m) => m.name !== 'Hidden Opus')) expect(out).toContain(`>${name}<`);
      expect(fusion).toHaveBeenCalledWith([{ provider, models }], false);
    } finally { useStore.setState({ settings: prev }); }
  });
});

describe('a chat on another computer', () => {
  // As that computer gives its providers out: no auth, token reference or key.
  const wire = [
    { id: '@gomi:a', kind: 'chatgpt', label: 'ChatGPT', enabled: true, account: { signedIn: true, email: 'me@home.example' } },
    { id: '@gomi:b', kind: 'chatgpt', label: 'ChatGPT', enabled: true, account: { signedIn: true, email: 'me@work.example' } },
    { id: '@gomi:cc', kind: 'claude-code', label: 'Claude', enabled: true, account: { signedIn: true, email: 'me@home.example', scope: 'personal', name: 'Personal', plan: 'max' } },
  ];
  it('shows its accounts, plans and usage as for this one', async () => {
    Object.assign(window, { nekko: { listComputers: async () => [{ id: 'gomi', name: 'Gomi' }], computerCatalog: async () => ({ providers: wire, workspaces: [] }) } });
    const limits = (usedPercent: number): SubscriptionLimits => ({ updatedAt: Date.now(), windows: [{ id: 'w', label: 'Weekly', scope: 'weekly', usedPercent, status: 'allowed', resetAt: Date.now() + 60000 }] }) as unknown as SubscriptionLimits;
    quota.byToken = { '@gomi:a': limits(41), '@gomi:cc': limits(73) };
    try {
      await useStore.getState().refreshComputers();
      const providers = useStore.getState().computerCatalogs.gomi.providers;
      const models = [{ id: 'gpt-6', providerId: '@gomi:a', name: 'GPT 6' }];
      const show = (id: string, open: boolean) => renderToStaticMarkup(<ModelPicker expanded={open} open={open} providers={providers} providerId={id} modelId="gpt-6" models={models} onOpenChange={() => {}} onProvider={() => {}} onModel={() => {}} />);
      const out = show('@gomi:a', true);
      expect(out).toContain('41% used');
      expect(out).toContain('me@work.example · Subscription');
      expect(out).toContain('Included in plan');
      expect(out).not.toContain('aria-disabled="true"');
      expect(show('@gomi:cc', true)).toContain('73% used');
      expect(show('@gomi:cc', true)).toContain('Personal · Max · me@home.example');
      expect(show('@gomi:a', false)).toContain('data-model-chip-account="true">me@home.example</span>');
    } finally { quota.byToken = {}; useStore.setState({ computers: [], computerCatalogs: {} }); }
  });
});
