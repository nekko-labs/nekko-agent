import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AppSettings, OAuthStatus, ProviderConfig } from '@nekko-agent/shared';
import { ONBOARDING_VERSION } from '@nekko-agent/shared';
import { WizardShell } from './WizardShell.js';
import { TermsLine, WelcomeStep } from './WelcomeStep.js';
import { ProvidersStep } from './ProvidersStep.js';
import { UpdatesOffer, cloudPerks, updatesOfferDue } from './UpdatesOffer.js';
import { YouStep, familiarFromFirstTime, firstTimeFromFamiliar, sameUses } from './YouStep.js';
import { WelcomeBackStep } from './WelcomeBackStep.js';
import { MakeItYoursStep, makeItYoursPatch } from './MakeItYoursStep.js';
import { levelForUses } from './seedDetail.js';
import { EXTRA_WEEK_OFFER_ENABLED } from './flags.js';
import { WorkTrackingStep } from './WorkTrackingStep.js';
import { ProjectManagementToggles } from '../WorkTrackingToggles.js';
import { ONBOARDING_STEPS, OWN_BUTTONS_STEP_IDS, SKIPPABLE_STEP_IDS, onboardingSteps, wizardTransition, type WizardState } from './onboardingMachine.js';

// The step components and the store read browser globals at import time;
// node has none, so provide the minimum first (hoisted above module imports
// and mock factories).
vi.hoisted(() => {
  (globalThis as { window?: unknown }).window = {
    innerWidth: 1280,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  };
});

// The wizard steps read slices of the store; tests seed the slices they assert
// on (e.g. an existing provider for the dedup check). Effects never run under
// renderToStaticMarkup, so IPC methods are never needed here.
const mockStoreState = vi.hoisted(() => ({
  settings: null as AppSettings | null,
  providers: [] as ProviderConfig[],
  setView: () => {},
  newChat: () => Promise.resolve(),
  applyTheme: () => {},
  refreshProviders: () => Promise.resolve(),
  refreshSettings: () => Promise.resolve(),
  pushToast: () => {},
  setOnboardingOpen: () => {},
}));

vi.mock('../../store.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../store.js')>()
  return {
    ...actual,
    useStore: (selector?: (s: unknown) => unknown) =>
      selector ? selector(mockStoreState) : mockStoreState,
  };
});

const { shouldAutoOpenOnboarding } = await import('../../store.js');

const TEST_STEPS = [
  { id: 'welcome', title: 'Hello' },
  { id: 'you', title: 'You' },
  { id: 'look', title: 'Make it yours' },
];

function shell(index: number, extra: { nextLabel?: string; showSkipStep?: boolean; legal?: React.ReactNode; corner?: React.ReactNode } = {}) {
  return renderToStaticMarkup(
    <WizardShell
      steps={TEST_STEPS}
      index={index}
      onBack={() => {}}
      onNext={() => {}}
      onSkipStep={() => {}}
      onGoTo={() => {}}
      nextLabel={extra.nextLabel}
      showSkipStep={extra.showSkipStep}
      legal={extra.legal}
      corner={extra.corner}
    >
      <p>step body</p>
    </WizardShell>,
  );
}

const at = (id: string) => ONBOARDING_STEPS.findIndex((s) => s.id === id);

const baseSettings = { providers: [] } as unknown as AppSettings;

describe('shouldAutoOpenOnboarding', () => {
  it('opens on a genuinely fresh install and not once setup is done', () => {
    expect(shouldAutoOpenOnboarding(baseSettings)).toBe(true);
    // nekkod saves the built-in engine's provider at every launch, so a fresh install has it.
    expect(shouldAutoOpenOnboarding({ ...baseSettings, providers: [{ id: 'nekko-engine', kind: 'llamacpp' }] as AppSettings['providers'] })).toBe(true);
    expect(
      shouldAutoOpenOnboarding({
        ...baseSettings,
        onboarding: { version: ONBOARDING_VERSION, completedAt: 1 },
      }),
    ).toBe(false);
    // Skipping writes the same flag: "don't auto-show again," not "did everything."
    expect(
      shouldAutoOpenOnboarding({
        ...baseSettings,
        onboarding: { version: ONBOARDING_VERSION, completedAt: 1, steps: { theme: 'skipped' } },
      }),
    ).toBe(false);
  });

  it('stays closed for installs that predate the wizard', () => {
    // completedAt is unset on every upgrade; a configured provider is the
    // signal that setup already happened, so the wizard must not ambush them.
    expect(
      shouldAutoOpenOnboarding({ ...baseSettings, providers: [{ id: 'p1' }] as AppSettings['providers'] }),
    ).toBe(false);
  });

  it('opens again on a setup that was quit part way, even with a provider connected on the way', () => {
    expect(
      shouldAutoOpenOnboarding({
        ...baseSettings,
        providers: [{ id: 'p1' }] as AppSettings['providers'],
        onboarding: { version: ONBOARDING_VERSION, step: 'providers', steps: { welcome: 'done' } },
      }),
    ).toBe(true);
    expect(
      shouldAutoOpenOnboarding({ ...baseSettings, onboarding: { version: ONBOARDING_VERSION, step: 'you', completedAt: 1 } }),
    ).toBe(false);
  });

  it('stays closed until settings have loaded', () => {
    expect(shouldAutoOpenOnboarding(null)).toBe(false);
    expect(shouldAutoOpenOnboarding(undefined)).toBe(false);
  });
});

describe('WizardShell', () => {
  it('renders as a modal dialog with step dots, controls, and focusable step region', () => {
    const html = shell(1);
    expect(html).toContain('role="dialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('aria-label="Nekko Agent setup"');
    expect(html).toContain('aria-label="Setup progress"');
    expect(html).toContain('aria-current="step"');
    expect(html.match(/aria-label="Step \d of 3:/g)).toHaveLength(3);
    for (const label of ['Back', 'Skip step', 'Next']) {
      expect(html).toContain(`>${label}<`);
    }
    // Back, Skip and Next are one centred group, not split to the two edges.
    expect(html).toMatch(/data-testid="setup-nav" class="[^"]*\bjustify-center\b/);
    // All three are one size: Back and Skip outlined, Next filled, each with the shared size class.
    for (const label of ['Back', 'Skip step']) expect(html).toMatch(new RegExp(`class="btn btn-outline setup-nav-button">${label}<`));
    expect(html).toMatch(/class="btn btn-primary setup-nav-button">Next</);
    expect(html).not.toContain('justify-between');
    expect(html.indexOf('>Back<')).toBeLessThan(html.indexOf('>Skip step<'));
    expect(html.indexOf('>Skip step<')).toBeLessThan(html.indexOf('>Next<'));
    expect(html).toContain('tabindex="-1"');
    expect(html).toContain('aria-label="You"');
    expect(html).toContain('step body');
  });

  it('has no Skip setup button and no skip-everything anywhere', () => {
    for (const index of [0, 1, 2]) {
      expect(shell(index)).not.toContain('Skip setup');
      expect(shell(index, { legal: 'x' })).not.toContain('Skip setup');
    }
  });

  it('has Back on every step after Hello, and none on Hello', () => {
    expect(shell(0)).not.toContain('>Back<');
    expect(shell(1)).toContain('>Back<');
    expect(shell(2)).toContain('>Back<');
  });

  it('swaps the label on the last step, and only leads the dots back', () => {
    const last = shell(2, { nextLabel: 'Done', showSkipStep: false });
    expect(last).toContain('>Done<');
    expect(last).not.toContain('>Skip step<');
    // Dots after the current one are disabled: the required pages can't be jumped over.
    const html = shell(1);
    expect(html.match(/<button[^>]*disabled=""[^>]*aria-label="Step 3 of 3/g) ?? html.match(/aria-label="Step 3 of 3[^>]*disabled/g)).toBeTruthy();
  });

  it('puts the corner in the header and a legal line directly above the primary button', () => {
    const html = shell(0, { corner: <span>corner thing</span>, legal: <span>agree line</span>, nextLabel: 'Let’s go' });
    expect(html.indexOf('aria-label="Setup progress"')).toBeLessThan(html.indexOf('corner thing'));
    expect(html.indexOf('corner thing')).toBeLessThan(html.indexOf('step body'));
    expect(html.indexOf('step body')).toBeLessThan(html.indexOf('agree line'));
    expect(html.indexOf('agree line')).toBeLessThan(html.indexOf('>Let’s go<'));
    expect(html).not.toContain('>Back<');
    // Hello's agreement and button follow its text inside the page, not pinned to the window's bottom.
    expect(html).toContain('data-testid="setup-intro-footer"');
    expect(html).not.toContain('data-testid="setup-nav"');
  });
});

describe('onboarding step content', () => {
  it('runs Hello, You, Models, Cloud models, Setting up, Your old chats, Make it yours, then ends in the first chat', () => {
    expect(ONBOARDING_STEPS.map((x) => x.id)).toEqual(['welcome', 'you', 'models', 'cloud', 'setup', 'import', 'look']);
    expect(onboardingSteps().map((x) => x.id)).toEqual(['welcome', 'you', 'models', 'cloud', 'setup', 'import', 'look']);
    for (const dropped of ['updates', 'detail', 'dictation', 'integrations', 'tracking', 'help', 'done', 'name', 'email', 'work', 'theme']) {
      expect(ONBOARDING_STEPS.map((x) => x.id)).not.toContain(dropped);
    }
  });

  it('reads a setup saved on a page that is gone as the page that replaced it', async () => {
    const { currentStepId } = await import('./onboardingMachine.js');
    expect(currentStepId('providers')).toBe('models');
    expect(currentStepId('updates')).toBe('you');
    expect(currentStepId('import')).toBe('import');
    expect(currentStepId('you')).toBe('you');
  });

  it('resumes a page this person does not get on the last page before it, never on Hello', async () => {
    const { stepIndex, onboardingSteps } = await import('./onboardingMachine.js');
    const restored = onboardingSteps(true);
    // Signed in on another computer and quit on Make it yours (which a restore skips): Your old chats.
    expect(restored[stepIndex(restored, 'look')].id).toBe('import');
    expect(restored[stepIndex(restored, 'import')].id).toBe('import');
    expect(restored[stepIndex(restored, 'cloud')].id).toBe('cloud');
    expect(stepIndex(onboardingSteps(), 'look')).toBe(onboardingSteps().length - 1);
    expect(stepIndex(restored, 'nonsense')).toBe(0);
  });

  it('keeps Hello and You without a Skip, and lets Cloud models be skipped', () => {
    expect(SKIPPABLE_STEP_IDS.has('welcome')).toBe(false);
    expect(SKIPPABLE_STEP_IDS.has('you')).toBe(false);
    expect(SKIPPABLE_STEP_IDS.has('look')).toBe(false);
    // Models needs no Skip (Next always works); Cloud models keeps one so nobody is stuck without a model.
    expect(SKIPPABLE_STEP_IDS.has('cloud')).toBe(true);
    expect(SKIPPABLE_STEP_IDS.has('models')).toBe(false);
    expect(OWN_BUTTONS_STEP_IDS.size).toBe(0);
  });

  it('agrees to the Terms and Privacy policy on the line above Let’s go, with both links', () => {
    const html = renderToStaticMarkup(<TermsLine />);
    expect(html).toContain('By clicking “Let’s go” you agree to the ');
    expect(html).toContain('href="https://nekkoagent.com/terms"');
    expect(html).toContain('>Terms of service</a>');
    expect(html).toContain('href="https://nekkoagent.com/privacy"');
    expect(html).toContain('>Privacy policy</a>.');
  });

  it('asks for the email in a pop-up with Nekko beside the title, the promise, a Nekko Cloud fold-out and an X, not Not now', () => {
    mockStoreState.settings = {} as AppSettings;
    const html = renderToStaticMarkup(<UpdatesOffer onClose={() => {}} onCreateAccount={() => {}} />);
    expect(html).toContain('Be first to use major updates and exclusive discounts.');
    expect(html).toContain('Leave your email and I’ll tell you when something big lands.');
    // That line sits under the email field (and describes it), not under the title.
    expect(html.indexOf('type="email"')).toBeLessThan(html.indexOf('Leave your email'));
    expect(html).toContain('aria-describedby="updates-offer-sub"');
    expect(html).toContain('We never sell or share your email, and we try our best never to spam. We aim for no more than once a week.');
    // Keep me posted waits for a valid address.
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Keep me posted<\/button>|<button[^>]*type="submit"[^>]*disabled/);
    expect(html).toContain('What’s Nekko Cloud?');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain('Optional');
    // Nekko comes first, then the title in the same row.
    expect(html.indexOf('<svg')).toBeLessThan(html.indexOf('Be first to use'));
    expect(html).toContain('aria-label="Close"');
    expect(html).not.toContain('Not now');
    expect(html).not.toContain('extra week');
    // The email field comes before the X in the DOM, so the pop-up opens with the cursor in it.
    expect(html.indexOf('type="email"')).toBeLessThan(html.indexOf('aria-label="Close"'));
    mockStoreState.settings = null;
  });

  it('shows the Nekko Cloud pop-up once, only after setup is finished and closed', () => {
    const done = { ...baseSettings, onboarding: { version: ONBOARDING_VERSION, completedAt: 1, cloudOffer: 'pending' } } as AppSettings;
    expect(updatesOfferDue(done, false)).toBe(true);
    // Not while setup is still on screen, nor before it finished.
    expect(updatesOfferDue(done, true)).toBe(false);
    expect(updatesOfferDue({ ...done, onboarding: { version: ONBOARDING_VERSION, cloudOffer: 'pending' } } as AppSettings, false)).toBe(false);
    // Once it was closed, answered, or never asked for (an upgrade, a sign-in restore), it stays away.
    expect(updatesOfferDue({ ...done, onboarding: { ...done.onboarding!, cloudOffer: 'shown' } }, false)).toBe(false);
    expect(updatesOfferDue({ ...done, onboarding: { version: ONBOARDING_VERSION, completedAt: 1 } } as AppSettings, false)).toBe(false);
    expect(updatesOfferDue(null, false)).toBe(false);
  });

  it('says what came back with the account, and skips Make it yours', () => {
    mockStoreState.settings = { userName: 'Sam', uses: ['code', 'design'], theme: 'dark', themePreset: 'x-plum-dark' } as AppSettings;
    const html = renderToStaticMarkup(<WelcomeBackStep />);
    for (const words of ['Welcome back, Sam!', 'Sam · Software, Design', '>Nekko<']) expect(html).toContain(words);
    expect(html).not.toContain('Connect to the internet');
    mockStoreState.settings = { theme: 'dark', defaultSavedModeId: 'local' } as AppSettings;
    const bare = renderToStaticMarkup(<WelcomeBackStep />);
    expect(bare).toContain('Welcome back!');
    expect(bare).toContain('Connect to the internet');
    mockStoreState.settings = null;
    expect(onboardingSteps(true).map((s) => s.id)).toEqual(['welcome', 'you', 'models', 'cloud', 'setup', 'import']);
  });

  it('reads the Nekko Cloud perks from the plan catalog', () => {
    const perks = cloudPerks();
    expect(perks.length).toBeGreaterThanOrEqual(3);
    expect(perks.join(' ')).toContain('every device');
  });

  it('keeps the extra-week offer off by default and shows it only when the flag is on', () => {
    expect(EXTRA_WEEK_OFFER_ENABLED).toBe(false);
    mockStoreState.settings = {} as AppSettings;
    const on = renderToStaticMarkup(<UpdatesOffer onClose={() => {}} onCreateAccount={() => {}} extraWeek />);
    expect(on).toContain('Get an extra week of Nekko Cloud free');
    mockStoreState.settings = null;
  });

  it('asks one page of questions that are all optional', () => {
    mockStoreState.settings = {} as AppSettings;
    const html = renderToStaticMarkup(<YouStep commitRef={{ current: null }} onSubmit={() => {}} />);
    expect(html).toContain('What should I call you?');
    expect(html).toContain('placeholder="Your name (optional)"');
    expect(html).toContain('Let me know all the things we’ll be working on together?');
    expect(html).not.toContain('Pick any');
    for (const use of ['Software', 'Design', 'Writing', 'Research', 'Work and docs', 'Learning', 'Just for fun', 'Exploring']) {
      expect(html).toContain(`>${use}<`);
    }
    // The interests are real buttons with a pressed state; the AI question is Yes / No radio buttons.
    expect(html.match(/<button[^>]*class="setup-chip"[^>]*aria-pressed="false"|<button[^>]*aria-pressed="false"[^>]*class="setup-chip"/g)).toHaveLength(8);
    expect(html).toContain('Familiar with AI?');
    expect(html).not.toContain('First time using AI?');
    expect(html).not.toContain('keep it simple');
    expect(html.match(/role="radio"/g)).toHaveLength(2);
    expect(html).toMatch(/class="setup-chip"[^>]*>Yes<|>Yes<\/button>/);
    expect(html).toContain('>No<');
    // Everything under the name field is left-aligned, in the same column as the field.
    expect(html).toContain('justify-start');
    expect(html).not.toContain('justify-center gap-2');
    mockStoreState.settings = null;
  });

  it('stores "Familiar with AI?" as its opposite, so first-time still means keep it simple', () => {
    // Yes (familiar) is not the first time; No is.
    expect(firstTimeFromFamiliar(true)).toBe(false);
    expect(firstTimeFromFamiliar(false)).toBe(true);
    expect(firstTimeFromFamiliar(undefined)).toBeUndefined();
    expect(familiarFromFirstTime(true)).toBe(false);
    expect(familiarFromFirstTime(false)).toBe(true);
    expect(familiarFromFirstTime(undefined)).toBeUndefined();
    // A saved first-time answer shows as No; a saved experienced one as Yes.
    mockStoreState.settings = { firstTimeAI: true } as AppSettings;
    const beginner = renderToStaticMarkup(<YouStep commitRef={{ current: null }} onSubmit={() => {}} />);
    expect(beginner).toMatch(/aria-checked="true"[^>]*>(<svg[^>]*>.*?<\/svg>)?No</);
    expect(beginner).toMatch(/aria-checked="false"[^>]*>Yes</);
    mockStoreState.settings = { firstTimeAI: false } as AppSettings;
    const experienced = renderToStaticMarkup(<YouStep commitRef={{ current: null }} onSubmit={() => {}} />);
    expect(experienced).toMatch(/aria-checked="false"[^>]*>No</);
    mockStoreState.settings = null;
  });

  it('offers Sign in as an outlined button at the end of the page, after Familiar with AI?', () => {
    mockStoreState.settings = {} as AppSettings;
    const html = renderToStaticMarkup(<YouStep commitRef={{ current: null }} onSubmit={() => {}} onSignIn={() => {}} />);
    expect(html).toMatch(/Have an account\?<button type="button" class="btn btn-outline[^"]*">Sign in<\/button>/);
    expect(html.indexOf('Familiar with AI?')).toBeLessThan(html.indexOf('Have an account?'));
    expect(html.lastIndexOf('role="radio"')).toBeLessThan(html.indexOf('Have an account?'));
    // Without a way to sign in (already restored), there is no line.
    expect(renderToStaticMarkup(<YouStep commitRef={{ current: null }} onSubmit={() => {}} />)).not.toContain('Have an account?');
    mockStoreState.settings = null;
  });

  it('draws the mascot at one size on every page after Hello', () => {
    mockStoreState.settings = { theme: 'dark', userName: 'Sam', uses: ['code'] } as unknown as AppSettings;
    const pages = [
      renderToStaticMarkup(<YouStep commitRef={{ current: null }} onSubmit={() => {}} />),
      renderToStaticMarkup(<MakeItYoursStep commitRef={{ current: null }} />),
      renderToStaticMarkup(<WelcomeBackStep />),
      renderToStaticMarkup(<UpdatesOffer onClose={() => {}} onCreateAccount={() => {}} />),
    ];
    for (const html of pages) expect(html).toContain('class="setup-nekko " viewBox="0 0 32 28" width="64"');
    mockStoreState.settings = null;
  });

  it('seeds the detail level from the uses: Software is the old developer seed, anything else Regular', () => {
    expect(levelForUses(['code'])).toBe('detailed');
    expect(levelForUses(['design', 'code'])).toBe('detailed');
    expect(levelForUses(['design'])).toBe('regular');
    expect(levelForUses([])).toBe('regular');
  });

  it('puts the theme up front and two quiet switches under it, both on', () => {
    mockStoreState.settings = { theme: 'dark' } as unknown as AppSettings;
    const html = renderToStaticMarkup(<MakeItYoursStep commitRef={{ current: null }} />);
    expect(html).toContain('Let’s make it yours.');
    expect(html).toContain('Change any of it later in Settings.');
    expect(html).toContain('Connect to the internet');
    expect(html).toContain('Cloud models, updates, and web search for your agents.');
    expect(html).toContain('Help out the Nekko team');
    expect(html).toContain('Send anonymous usage and crash reports. Never your chats or files.');
    expect(html.match(/role="switch" aria-checked="true"/g)).toHaveLength(2);
    // Custom colors is a quiet disclosure with the colour wheel beside it, not the tile with its hint.
    expect(html).toContain('Custom colors');
    expect(html).toContain('data-custom-colors-wheel');
    expect(html).not.toContain('theme-custom-trigger');
    expect(html).not.toContain('Tune the accent');
    expect(html).not.toContain('Your agents can’t connect to the internet');
    mockStoreState.settings = null;
  });

  it('maps internet off to new chats starting in Local only, and on leaves the default alone', () => {
    expect(makeItYoursPatch({}, true, true).defaultSavedModeId).toBeUndefined();
    expect(makeItYoursPatch({}, false, true).defaultSavedModeId).toBe('local');
  });

  it('records Help out the Nekko team through telemetryChoice, on by default and off when switched off', () => {
    const on = makeItYoursPatch({}, true, true).telemetry;
    expect(on).toMatchObject({ enabled: true, terms: 2 });
    expect(on?.installId).toBeTruthy();
    expect(makeItYoursPatch({}, true, false).telemetry).toEqual({ enabled: false });
    // Already on: nothing to write; already off by choice: stays off.
    expect(makeItYoursPatch({ telemetry: { enabled: true } }, true, true).telemetry).toBeUndefined();
    expect(makeItYoursPatch({ telemetry: { enabled: false } }, true, false).telemetry).toBeUndefined();
  });

  it('greets as Nekko, with the mascot drawn but hidden from screen readers', () => {
    const html = renderToStaticMarkup(<WelcomeStep />);
    expect(html).toContain('Hi, I’m Nekko.');
    expect(html).toContain('class="setup-nekko');
    expect(html).not.toContain('#c99bb3');
  });

  it('offers the online options, a local scan, and the Nekko Agent deep link', () => {
    mockStoreState.providers = [];
    const html = renderToStaticMarkup(<ProvidersStep />);
    expect(html).toContain('Connect a model');
    expect(html).toContain('>Claude<');
    expect(html).toContain('>ChatGPT / OpenAI<');
    expect(html).toContain('OpenRouter');
    expect(html).toContain('OpenAI-compatible');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('Nekko Agent');
    expect(html).toContain('Open Model Server');
    expect(html).toContain('Models');
    // The local probe runs on mount; SSR shows the in-flight state.
    expect(html).toContain('Checking for Ollama, LM Studio, and vLLM');
  });

  it('shows a configured provider kind as connected instead of offering a re-add', () => {
    mockStoreState.providers = [
      {
        id: 'p1',
        kind: 'anthropic',
        label: 'Claude (subscription)',
        baseUrl: 'https://api.anthropic.com',
        auth: 'subscription',
        enabled: true,
      } as ProviderConfig,
    ];
    try {
      const html = renderToStaticMarkup(<ProvidersStep />);
      expect(html).toContain('Connected');
      expect(html).toContain('Claude (subscription)');
      // The subscription sign-in only renders inside a card that isn't
      // connected, so it can't appear for the already-configured kind.
      expect(html).not.toContain('Sign in with Claude');
      // Other kinds still offer setup, and the default-provider offer appears.
      expect(html).toContain('Set up');
      expect(html).toContain('Use one as your default?');
    } finally {
      mockStoreState.providers = [];
    }
  });

  it('labels a saved OpenAI API key honestly under the shared ChatGPT card', () => {
    // The card covers both paths, so a plain API key must not read as a
    // ChatGPT subscription in the connected state.
    mockStoreState.providers = [
      {
        id: 'p1',
        kind: 'openai',
        label: 'OpenAI',
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'sk-test',
        enabled: true,
      } as ProviderConfig,
    ];
    try {
      const html = renderToStaticMarkup(<ProvidersStep />);
      expect(html).toContain('>ChatGPT / OpenAI<');
      expect(html).toContain('Connected');
      expect(html).toContain('OpenAI (API key)');
      expect(html).not.toContain('Sign in with ChatGPT');
    } finally {
      mockStoreState.providers = [];
    }
  });

  it('maps a subscription sign-in to a provider config without secrets', async () => {
    const { subscriptionProviderConfig, matchingProviders } = await import('../providers/AddProvider.js');
    const cfg = subscriptionProviderConfig({
      tokenKey: 'chatgpt',
      provider: 'chatgpt',
      connected: true,
      state: 'success',
      accountId: 'acct_1',
    } as OAuthStatus);
    expect(cfg.kind).toBe('chatgpt');
    expect(cfg.auth).toBe('subscription');
    expect(cfg.tokenKey).toBe('chatgpt');
    expect(cfg.accountId).toBe('acct_1');
    expect(cfg).not.toHaveProperty('apiKey');
    expect(matchingProviders([cfg], ['chatgpt', 'openai'])).toHaveLength(1);
    expect(matchingProviders([cfg], ['anthropic'])).toHaveLength(0);
  });
});

describe('onboarding state machine', () => {
  const initial: WizardState = { index: 0, steps: {} };

  it('advances through steps and marks each done on Next', () => {
    let state = initial;
    for (let i = 0; i < ONBOARDING_STEPS.length; i++) {
      const { state: next, complete } = wizardTransition(state, { type: 'next' });
      expect(complete).toBe(i === ONBOARDING_STEPS.length - 1);
      if (i < ONBOARDING_STEPS.length - 1) expect(next.index).toBe(i + 1);
      expect(next.steps[ONBOARDING_STEPS[i].id]).toBe('done');
      state = next;
    }
  });

  it('walks every page to Make it yours, then finishes', () => {
    const pages = onboardingSteps();
    let state = initial;
    for (let i = 0; i < pages.length - 1; i++) state = wizardTransition(state, { type: 'next' }, pages).state;
    expect(pages[state.index].id).toBe('look');
    const { state: end, complete } = wizardTransition(state, { type: 'next' }, pages);
    expect(complete).toBe(true);
    expect(end.steps['import']).toBe('done');
    expect(end.steps['look']).toBe('done');
  });

  it('offers Your old chats to everyone without looking in Downloads: the person picks the file', async () => {
    // There is no Downloads lookup left to call (the `downloadsDir` API is gone); the page only offers the picker.
    const { ImportStep } = await import('./ImportStep.js');
    const html = renderToStaticMarkup(<ImportStep />);
    expect(html).toContain('Want your old chats here too?');
    expect(html).toContain('Pick a data export from Grok, ChatGPT or Claude.');
    expect(html).not.toContain('Downloads');
    // The picker is a real outlined button here, not Settings' small ghost one.
    expect(html).toMatch(/class="btn btn-outline" data-import-choose/);
  });

  it('moves back one step without mutating the outcome map, and never before Hello', () => {
    const forward = wizardTransition(initial, { type: 'next' }).state;
    const back = wizardTransition(forward, { type: 'back' }).state;
    expect(back.index).toBe(0);
    expect(back.steps).toEqual(forward.steps);
    expect(wizardTransition(initial, { type: 'back' }).state.index).toBe(0);
  });

  it('skips one page at a time and records it', () => {
    const { state, complete } = wizardTransition({ index: at('cloud'), steps: {} }, { type: 'skipStep' });
    expect(complete).toBe(false);
    expect(state).toEqual({ index: at('setup'), steps: { cloud: 'skipped' } });
  });

  it('completes on Next or skip from the last page', () => {
    const last = ONBOARDING_STEPS.length - 1;
    expect(wizardTransition({ index: last, steps: {} }, { type: 'next' })).toMatchObject({ complete: true, state: { steps: { look: 'done' } } });
    expect(wizardTransition({ index: last, steps: {} }, { type: 'skipStep' })).toMatchObject({ complete: true, state: { steps: { look: 'skipped' } } });
  });
});

describe('work tracking', () => {
  const checkbox = (html: string, label: string) => html.match(new RegExp(`<input[^>]*aria-label="${label}"[^>]*>`))?.[0] ?? '';

  it('asks with issues and PR links on and every include opt-in', () => {
    mockStoreState.settings = null;
    const html = renderToStaticMarkup(<WorkTrackingStep />);
    expect(checkbox(html, 'File an issue for each change')).toContain('checked');
    expect(checkbox(html, 'Link each PR to its issue')).toContain('checked');
    expect(checkbox(html, 'Include my prompt in issues')).not.toContain('checked');
    expect(checkbox(html, 'Include my screenshots in PR descriptions')).not.toContain('checked');
    // The step itself is the question, so it never shows the "asks later" note.
    expect(html).not.toContain('Nekko asks the first time');
  });

  it('starts from saved choices on a replay', () => {
    mockStoreState.settings = { projectManagement: { createIssue: false }, pullRequests: { includeScreenshots: true } } as unknown as AppSettings;
    const html = renderToStaticMarkup(<WorkTrackingStep />);
    expect(checkbox(html, 'File an issue for each change')).not.toContain('checked');
    expect(checkbox(html, 'Include my screenshots in PR descriptions')).toContain('checked');
    mockStoreState.settings = null;
  });

  it('marks unanswered includes in Settings as asked the first time', () => {
    const html = renderToStaticMarkup(<ProjectManagementToggles value={{ includePrompt: false }} onChange={() => {}} />);
    expect(html.match(/Nekko asks the first time/g)).toHaveLength(2);
    expect(checkbox(html, 'File an issue for each change')).toContain('checked');
  });
});

describe('replaying You', () => {
  it('treats the same uses in any order as unchanged, so a replay keeps What shows', () => {
    expect(sameUses(['code', 'design'], ['design', 'code'])).toBe(true);
    expect(sameUses(['code'], ['code', 'design'])).toBe(false);
    expect(sameUses([], [])).toBe(true);
  });
});
