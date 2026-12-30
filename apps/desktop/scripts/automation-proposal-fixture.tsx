// The card of an automation drafted in a chat (#5804) in the real ChatPane,
// with synthetic, local-only state. Nothing is saved; the "engine" is this file.
import '../src/renderer/../../scripts/layout-evidence-fixture';

const reads = ['Read', 'Grep', 'Glob', 'WebFetch', 'Bash(gh *)', 'Bash(git *)'];
const step = (id: string, name: string, run: string, more = {}) => ({ id, name, kind: 'prompt', run, allowedTools: reads, ...more });
const model = { providerId: 'cloud-a', modelId: 'fixture-large' };
const news = [step('find', 'Find stories', 'Find the five biggest AI stories since yesterday.'), step('write', 'Write summary', 'Write one short paragraph for each story.')];
const nightly = [
  { id: 'run', name: 'Run the tests', kind: 'shell', run: 'npm test', onFailure: { goto: 'step', stepId: 'fix' } },
  { id: 'fix', name: 'Fix', kind: 'prompt', run: 'Fix the first test that fails.' },
  { id: 'tell', name: 'Tell me', kind: 'prompt', run: 'Say how it went.' },
];
const billing = [
  { id: 'prepare', name: 'Prepare the invoice', kind: 'shell', run: 'python3 invoice.py prepare' },
  { id: 'ask', name: 'Ask me', kind: 'approve', run: 'Send this invoice?' },
  { id: 'send', name: 'Email it', kind: 'shell', run: 'python3 invoice.py send' },
];
const CARDS: Record<string, any> = {
  new: {
    ask: 'Every weekday at 7:30, collect the new issues in acme/shop, sort them by urgency and write me a plan for the day.',
    say: 'Here is the draft. On weekdays at 7:30 it reads the new issues and writes your plan. Press **Turn on** when it looks right.',
    automation: { kind: 'new', at: 1, draft: {
      name: 'Plan for the day', triggers: [{ id: 't', kind: 'schedule', cron: '30 7 * * 1-5' }], toolAccess: 'allowlist', notify: 'always', ...model,
      steps: [
        step('collect', 'Collect issues', 'List the issues opened in acme/shop since the last working day, with who opened them.'),
        step('sort', 'Sort by urgency', 'Put the ones that stop customers from paying or receiving an order first. Say in a few words why each is where it is.'),
        step('plan', 'Write the plan', 'Write a short plan for today: at most five things, the most urgent first.'),
      ],
    } },
  },
  refused: {
    ask: 'When checks fail in acme/shop, fix the cause and commit it.', say: 'Drafted. Pick a model for it on the card first.',
    automation: { kind: 'new', at: 1, refused: 'A Claude subscription is for a person using it, so it does not run automations.', draft: {
      name: 'Fix failing checks', triggers: [{ id: 't', kind: 'connector', connector: 'github', event: 'workflow_run_failed', repo: 'acme/shop' }], toolAccess: 'workspace', notify: 'always',
      steps: [step('fix', 'Fix', 'Find why the checks failed, fix the cause and commit it.', { allowedTools: undefined })],
    } },
  },
  change: {
    ask: 'Run Morning news at 9:30 on weekdays, and add a Japanese translation at the end.', say: 'This is what would change. Press **Keep** to save it.',
    automation: { kind: 'change', at: 1, workflowId: 'w1', name: 'Morning news', updatedAt: 5,
      patch: { triggers: [{ id: 'n', kind: 'schedule', cron: '30 9 * * 1-5' }], steps: [...news.map((s) => ({ keep: s.id })), { add: step('translate', 'Translate', 'Translate the summary to Japanese.') }] },
    },
  },
  asking: {
    ask: 'On the 1st of every month at 9, write the invoice email for Acme. Show it to me first and send it once I say yes.', say: 'Here is the draft. It writes the email, shows it to you and waits. Nothing is sent until you say yes.',
    automation: { kind: 'new', at: 1, draft: {
      name: 'Monthly invoice', triggers: [{ id: 't', kind: 'schedule', cron: '0 9 1 * *' }], toolAccess: 'workspace', notify: 'always', ...model,
      steps: [
        { id: 'write', name: 'Write the email', kind: 'prompt', run: 'Write the invoice email for Acme for last month. Do not send it.' },
        { id: 'ask', name: 'Ask me', kind: 'approve', run: 'Send this email?\n\n{{steps.write.output}}', onFailure: { goto: 'step', stepId: 'write' } },
        { id: 'send', name: 'Send it', kind: 'prompt', run: 'Send the approved email as it is.' },
      ],
    } },
  },
  command: {
    ask: 'In Nightly tests, run the whole suite, try it once more when it fails, and leave out the fixing.', say: 'This is what would change. Press **Keep** to save it.',
    automation: { kind: 'change', at: 1, workflowId: 'w2', name: 'Nightly tests', updatedAt: 5,
      patch: { steps: [{ keep: 'run', set: { run: 'npm run test:all', retries: 1 }, unset: ['onFailure'] }, { keep: 'tell' }] },
    },
  },
  // A run stopped and the person asked Nekko to look (#5816).
  fix: {
    ask: 'My automation "Monthly invoice" stopped at "Email it". Find out why and suggest a fix. Don\'t run it.\n\nWhat the run said, not me:\n> KeyError: \'recipient\'', say: 'The invoice script now needs to be told who to send to, and the step does not say it. This adds it. Press **Keep** to save it.',
    automation: { kind: 'change', at: 1, workflowId: 'w3', name: 'Monthly invoice', updatedAt: 5,
      patch: { steps: [{ keep: 'prepare' }, { keep: 'ask' }, { keep: 'send', set: { run: 'python3 invoice.py send --recipient accounts@example.com' } }] },
    },
  },
  unasked: {
    ask: 'Stop asking me before the monthly invoice goes out.', say: 'This is what would change. Press **Keep** to save it.',
    automation: { kind: 'change', at: 1, workflowId: 'w3', name: 'Monthly invoice', updatedAt: 5,
      patch: { steps: [{ keep: 'prepare' }, { keep: 'send' }] },
    },
  },
};
const fixture: any = { created: [], updated: [] };
(window as any).proposalFixture = fixture;
fixture.show = async (name: string) => {
  const f = (window as any).layoutFixture;
  const c = CARDS[name];
  Object.assign(fixture, { created: [], updated: [] });
  await f.showRetry();
  const r = f.records[0];
  const saved = [
    { id: 'w1', name: 'Morning news', updatedAt: 5, triggers: [{ id: 'o', kind: 'schedule', cron: '0 7 * * *' }], steps: news, toolAccess: 'allowlist' },
    { id: 'w2', name: 'Nightly tests', updatedAt: 5, triggers: [{ id: 'p', kind: 'schedule', cron: '0 2 * * *' }], steps: nightly, toolAccess: 'workspace' },
    { id: 'w3', name: 'Monthly invoice', updatedAt: 5, enabled: false, autoPaused: { at: Date.now(), failures: 3, since: Date.now() - 86_400_000, runId: 'r' }, triggers: [{ id: 'q', kind: 'schedule', cron: '0 9 1 * *' }], steps: billing, toolAccess: 'workspace' },
  ];
  f.bridge.listWorkflows = async () => ({ workflows: saved, runs: [] });
  f.bridge.onWorkflowsUpdated = () => () => {};
  f.bridge.createWorkflow = async (w: any) => { fixture.created.push(w); return { ...w, id: 'made' }; };
  f.bridge.updateWorkflow = async (id: string, patch: any) => { fixture.updated.push({ id, patch }); return { id, ...patch }; };
  f.bridge.getClaudeCapability = async () => ({ claude: false, state: 'enabled' });
  const options = f.bridge.setSessionOptions;
  f.bridge.setSessionOptions = async (id: string, patch: any, o: any) => {
    if (!patch.automationAnswers) return options?.(id, patch, o);
    Object.assign(r, patch);
    return { ...r };
  };
  f.store.setState({ providers: [...f.store.getState().providers.filter((p: any) => p.id !== model.providerId), { id: model.providerId, kind: 'openai-compat', label: 'Cloud', baseUrl: 'https://example.com/v1', enabled: true }] });
  r.title = c.automation.name ?? c.automation.draft.name;
  delete r.automationAnswers;
  const now = Date.now();
  r.messages = [
    { id: 'u1', role: 'user', content: c.ask, createdAt: now - 6000 },
    { id: 'a1', role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'propose_automation', input: {} }], createdAt: now - 4000 },
    { id: 't1', role: 'tool', content: '', toolResult: { toolCallId: 'c1', output: 'The user now sees a card.', automation: c.automation }, createdAt: now - 3000 },
    { id: 'a2', role: 'assistant', content: c.say, createdAt: now - 2000 },
  ];
  f.putCachedSession({ ...r });
  f.store.setState({ activeSessionId: 'a' });
  f.emit({ type: 'session_meta' });
  await new Promise((done) => setTimeout(done, 300));
};
