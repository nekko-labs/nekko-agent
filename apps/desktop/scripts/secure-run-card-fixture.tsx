// The secure run card (#5914) in the real ChatPane, with synthetic, local-only
// state. Nothing runs and nothing is written; the "engine" is this file.
// Through ../src/renderer so a baseline run (NEKKO_TEST_SOURCE) loads the base's fixture too.
import '../src/renderer/../../scripts/layout-evidence-fixture';

const PUSH = `Set up iPhone push notifications
file APNS_KEY_P8: Push key from Apple (.p8) https://developer.apple.com/account/resources/authkeys/list
text APNS_KEY_ID: Key ID (10 characters) from APNS_KEY_P8 AuthKey_*.p8
text APNS_TEAM_ID: Team ID (10 characters)
run fly secrets import -a nekko-agent-relay
input
APNS_KEY_P8="""{{APNS_KEY_P8}}"""
APNS_KEY_ID={{APNS_KEY_ID}}
APNS_TEAM_ID={{APNS_TEAM_ID}}`;
const STRIPE = `Check that the Stripe key works
secret STRIPE_KEY: Stripe secret key https://dashboard.stripe.com/apikeys
run curl --silent --show-error --fail --config - https://api.stripe.com/v1/balance
input
oauth2-bearer = {{STRIPE_KEY}}`;
const DEPLOY = `Restart the push relay
use fly
use github
run fly apps restart nekko-agent-relay`;
// A key in the command itself, which the engine refuses, and the reply after it was told why.
const BAD = `Save the OpenAI key for GitHub Actions
secret OPENAI_API_KEY: OpenAI key https://platform.openai.com/api-keys
run gh secret set OPENAI_API_KEY --body {{OPENAI_API_KEY}} --repo acme/widgets`;
const WHY = 'OPENAI_API_KEY is part of the command itself, where other programs could read it. Put it in the input instead.';
const FIX = `The key form can't run: ${WHY}\nWrite the whole \`secure-run\` block again with that fixed. If the command needs no key, give it in an ordinary code block.`;
const GOOD = `Save the OpenAI key for GitHub Actions
secret OPENAI_API_KEY: OpenAI key https://platform.openai.com/api-keys
run gh secret set OPENAI_API_KEY --repo acme/widgets
input
{{OPENAI_API_KEY}}`;
const CARDS: Record<string, any> = {
  refused: { body: BAD, ask: 'Add my OpenAI key to the widgets repo.', say: 'Paste the key here:', refused: { refused: WHY, fix: FIX }, card: { title: 'Save the OpenAI key' } },
  // As a local model wrote it, and as the engine saves it (nekko_tools::secure_run::mend).
  marksRaw: { ask: 'Add my OpenAI key to the widgets repo.', say: 'Paste the key here:', raw: `\`secure-run\`\n${GOOD}\n\`/secure-run\``, card: { title: 'Save the OpenAI key for GitHub Actions' } },
  fixed: {
    body: BAD, ask: 'Add my OpenAI key to the widgets repo.', say: 'Paste the key here:', refused: { refused: WHY, fix: null },
    then: [FIX, `The key now goes in as input:\n\n\`\`\`secure-run\n${GOOD}\n\`\`\``],
    card: {
      title: 'Save the OpenAI key for GitHub Actions', command: 'gh secret set OPENAI_API_KEY --repo acme/widgets', program: 'gh', env: [], input: '{{OPENAI_API_KEY}}',
      fields: [{ kind: 'secret', name: 'OPENAI_API_KEY', label: 'OpenAI key', link: 'https://platform.openai.com/api-keys' }],
    },
  },
  deploy: {
    body: DEPLOY, ask: 'Restart the push relay. My Fly token is in Hypergate.', say: 'This restarts the relay’s machines with your Fly token:',
    card: { title: 'Restart the push relay', command: 'fly apps restart nekko-agent-relay', program: 'fly', env: [], uses: ['fly', 'github'], fields: [] },
    keys: [{ use: 'fly', name: 'Fly.io API token', state: 'ask' }, { use: 'github', name: 'GitHub personal access token', state: 'ready' }],
  },
  push: {
    body: PUSH, ask: 'Set up push notifications for the iPhone app.', say: 'The relay is ready for the push key. Create one on Apple’s site, then fill this in:',
    card: {
      title: 'Set up iPhone push notifications', command: 'fly secrets import -a nekko-agent-relay', program: 'fly', env: [],
      input: PUSH.split('input\n')[1],
      fields: [
        { kind: 'file', name: 'APNS_KEY_P8', label: 'Push key from Apple (.p8)', link: 'https://developer.apple.com/account/resources/authkeys/list' },
        { kind: 'text', name: 'APNS_KEY_ID', label: 'Key ID (10 characters)', from: { field: 'APNS_KEY_P8', pattern: 'AuthKey_*.p8' } },
        { kind: 'text', name: 'APNS_TEAM_ID', label: 'Team ID (10 characters)' },
      ],
    },
  },
  stripe: {
    body: STRIPE, ask: 'Can you check our Stripe key works?', say: 'Yes, without me seeing it:',
    card: {
      title: 'Check that the Stripe key works', command: 'curl --silent --show-error --fail --config - https://api.stripe.com/v1/balance', program: 'curl', env: [],
      input: 'oauth2-bearer = {{STRIPE_KEY}}', host: 'api.stripe.com',
      fields: [{ kind: 'secret', name: 'STRIPE_KEY', label: 'Stripe secret key', link: 'https://dashboard.stripe.com/apikeys' }],
    },
    canSave: ['STRIPE_KEY'],
  },
};
const fixture: any = { given: [], run: { status: 'open' }, told: 0, sent: [] };
CARDS.marks = { ...CARDS.fixed, body: GOOD, refused: undefined, then: undefined };
(window as any).secureRunFixture = fixture;

/** What the engine answers next, once the card asks. */
fixture.finish = (run: any) => { fixture.run = { ...fixture.run, endedAt: fixture.run.startedAt + 4000, ...run }; };
fixture.show = async (name: string) => {
  const f = (window as any).layoutFixture;
  const c = CARDS[name];
  Object.assign(fixture, { given: [], saves: [], asked: [], trashed: [], run: { status: 'open' }, told: 0, sent: [] });
  fixture.keys = c.keys ?? [];
  f.bridge.secureRunCard = async (_s: string, m: string) => c.refused && m === 'a1' ? c.refused : ({ card: c.card, run: fixture.run, keys: fixture.keys, canSave: c.canSave ?? [] });
  f.bridge.secureRunState = async () => fixture.run;
  f.bridge.secureRun = async (_s: string, _m: string, _b: string, values: any, save: string[]) => {
    fixture.given.push(values);
    fixture.saves.push(save);
    return (fixture.run = { status: 'running', startedAt: Date.now() });
  };
  f.bridge.secureRunEnd = async (_s: string, _m: string, _b: string, how: string) => {
    if (how === 'stop') { fixture.run = { ...fixture.run, status: 'stopped' }; return true; }
    return ++fixture.told === 1;
  };
  f.bridge.secureRunKey = async (_s: string, _m: string, _b: string, use: string) => { fixture.asked.push(use); return null; };
  // Where a dropped file is, which only the app's own window can tell.
  f.bridge.pathForFile = (file: File) => `/Users/me/Downloads/${file.name}`;
  f.bridge.secureRunTrash = async (_s: string, _m: string, _b: string, field: string) => {
    fixture.trashed.push(field);
    const files = fixture.run.files.map((x: any) => (x.field === field ? { ...x, ...fixture.trashAnswer } : x));
    return (fixture.run = { ...fixture.run, files });
  };
  await f.showRetry();
  // The one line the agent hears.
  f.bridge.sendChat = async (opts: any) => { fixture.sent.push(opts.text ?? opts.message ?? JSON.stringify(opts)); };
  const r = f.records[0];
  r.title = c.card.title;
  r.messages = [
    { id: 'u1', role: 'user', content: c.ask, createdAt: Date.now() - 4000 },
    { id: 'a1', role: 'assistant', content: `${c.say}\n\n${c.raw ?? `\`\`\`secure-run\n${c.body}\n\`\`\``}`, createdAt: Date.now() - 2000 },
    ...(c.then ?? []).map((content: string, i: number) => ({ id: i ? 'a2' : 'u2', role: i ? 'assistant' : 'user', content, createdAt: Date.now() - 1000 + i })),
  ];
  f.putCachedSession({ ...r });
  f.store.setState({ activeSessionId: 'a' });
  f.emit({ type: 'session_meta' });
  await new Promise((done) => setTimeout(done, 300));
};
