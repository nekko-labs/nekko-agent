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
const CARDS: Record<string, any> = {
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
(window as any).secureRunFixture = fixture;

/** What the engine answers next, once the card asks. */
fixture.finish = (run: any) => { fixture.run = { ...fixture.run, endedAt: fixture.run.startedAt + 4000, ...run }; };
fixture.show = async (name: string) => {
  const f = (window as any).layoutFixture;
  const c = CARDS[name];
  Object.assign(fixture, { given: [], saves: [], asked: [], run: { status: 'open' }, told: 0, sent: [] });
  fixture.keys = c.keys ?? [];
  f.bridge.secureRunCard = async () => ({ card: c.card, run: fixture.run, keys: fixture.keys, canSave: c.canSave ?? [] });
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
  await f.showRetry();
  // The one line the agent hears.
  f.bridge.sendChat = async (opts: any) => { fixture.sent.push(opts.text ?? opts.message ?? JSON.stringify(opts)); };
  const r = f.records[0];
  r.title = c.card.title;
  r.messages = [
    { id: 'u1', role: 'user', content: c.ask, createdAt: Date.now() - 4000 },
    { id: 'a1', role: 'assistant', content: `${c.say}\n\n\`\`\`secure-run\n${c.body}\n\`\`\``, createdAt: Date.now() - 2000 },
  ];
  f.putCachedSession({ ...r });
  f.store.setState({ activeSessionId: 'a' });
  f.emit({ type: 'session_meta' });
  await new Promise((done) => setTimeout(done, 300));
};
