import {describe, expect, it} from 'vitest';
import {fmt} from './ui.js';
import {createMock, DEFAULT_POLICIES, DEFAULT_ROUTING} from './mock.js';

const NOW = Date.parse('2026-12-08T00:30:00Z');

describe('fmt', () => {
  it('formats money from the minor unit, whole above a thousand', () => {
    expect(fmt.money(86400)).toBe('$864.00');
    expect(fmt.money(22050000)).toBe('$220,500');
    expect(fmt.money(2000, 'USD', {whole: true})).toBe('$20');
    expect(fmt.money(null)).toBe('--');
  });

  it('formats shares and durations', () => {
    expect(fmt.pct(0.64)).toBe('64%');
    expect(fmt.pct(0.0064, 2)).toBe('0.64%');
    expect(fmt.ms(84)).toBe('84 ms');
    expect(fmt.ms(3100)).toBe('3.1 s');
    expect(fmt.dur(540)).toBe('9 min');
    expect(fmt.dur(3.4 * 3600)).toBe('3.4 hr');
  });

  it('says how long ago or how soon, against a fixed now', () => {
    expect(fmt.rel(new Date(NOW - 20e3).toISOString(), NOW)).toBe('just now');
    expect(fmt.rel(new Date(NOW - 14 * 60e3).toISOString(), NOW)).toBe('14 min ago');
    expect(fmt.rel(new Date(NOW - 26 * 3600e3).toISOString(), NOW)).toBe('1 day ago');
    expect(fmt.rel(new Date(NOW + 3 * 86400e3).toISOString(), NOW)).toBe('in 3 days');
  });

  it('picks a unit for a monitor value', () => {
    expect(fmt.value(9913000, 'money', 'USD')).toBe('$99,130');
    expect(fmt.value(0.99962, 'pct2')).toBe('99.96%');
    expect(fmt.value(184, 'count')).toBe('184');
  });
});

describe('the sample API', () => {
  const mock = createMock({now: NOW});

  it('answers every path the portal asks for', async () => {
    const org = '/v1/orgs/org-acme';
    const paths = [
      '/v1/staff/monitors', '/v1/staff/revenue', '/v1/staff/customers', '/v1/staff/health', '/v1/staff/features',
      '/v1/staff/social/mentions?status=new', '/v1/staff/social/summary', '/v1/staff/social/sources', '/v1/staff/social/keywords', '/v1/staff/social/posts',
      '/v1/staff/signups', '/v1/staff/users', '/v1/staff/feedback', '/v1/staff/outreach/contacts', '/v1/staff/newsletters', '/v1/staff/audit', '/v1/staff/members',
      '/v1/orgs', `${org}/console`, `${org}/people`, `${org}/billing`, `${org}/budgets`, `${org}/usage?days=30`, `${org}/security`, `${org}/activity`,
      `${org}/fleet/summary`, `${org}/fleet/machines?limit=50`, `${org}/fleet/policies`, `${org}/fleet/routing`, `${org}/fleet/enroll-tokens`,
    ];
    for (const path of paths) await expect(mock.api(path), path).resolves.toBeTruthy();
  });

  it('answers 404 for a path it does not know and for an unknown organization', async () => {
    await expect(mock.api('/v1/nothing')).rejects.toMatchObject({status: 404});
    await expect(mock.api('/v1/orgs/org-nobody/console')).rejects.toMatchObject({status: 404});
  });

  it('keeps the same sample fleet between calls', async () => {
    const a = await mock.api('/v1/orgs/org-acme/fleet/summary');
    const b = await mock.api('/v1/orgs/org-acme/fleet/summary');
    expect(a.counts).toEqual(b.counts);
    expect(a.counts.total).toBe(4200);
    expect(a.counts.online + a.counts.offline).toBe(4200);
    expect(a.pools.reduce((n, p) => n + p.cells.length, 0)).toBe(4200);
  });

  it('gives an organization with no machines a fleet with no telemetry', async () => {
    const empty = await mock.api('/v1/orgs/org-fjord/fleet/summary');
    expect(empty.telemetry).toBe('none');
    expect(empty.counts.total).toBe(0);
  });
});

describe('the machine filter', () => {
  const mock = createMock({now: NOW});
  const list = q => mock.api(`/v1/orgs/org-acme/fleet/machines?limit=200&q=${encodeURIComponent(q)}`);

  it('narrows with different words and widens with commas', async () => {
    const all = await list('');
    const vms = await list('kind:vm');
    const spot = await list('kind:spot');
    const both = await list('kind:vm,spot');
    expect(all.total).toBe(4200);
    expect(both.total).toBe(vms.total + spot.total);
    const tokyoInUse = await list('pool:tokyo is:person');
    expect(tokyoInUse.total).toBeGreaterThan(0);
    expect(tokyoInUse.rows.every(m => m.poolId === 'pool-ws-tokyo' && ['person', 'yielding'].includes(m.presence))).toBe(true);
    expect(tokyoInUse.total).toBeLessThan((await list('pool:tokyo')).total);
  });

  it('matches a bare word against the name and its person', async () => {
    const byName = await list('gpu-osa-0001');
    expect(byName.rows.map(m => m.name)).toEqual(['gpu-osa-0001']);
    expect(byName.fleetTotal).toBe(4200);
  });

  it('pages through a result', async () => {
    const first = await mock.api('/v1/orgs/org-acme/fleet/machines?limit=50');
    const second = await mock.api(`/v1/orgs/org-acme/fleet/machines?limit=50&cursor=${first.nextCursor}`);
    expect(first.rows).toHaveLength(50);
    expect(second.rows[0].id).not.toBe(first.rows[0].id);
  });
});

describe('acting on the sample fleet', () => {
  it('pauses what a filter matches and resumes it', async () => {
    const mock = createMock({now: NOW});
    const before = await mock.api('/v1/orgs/org-acme/fleet/machines?q=pool:laptops%20state:online&limit=1');
    const res = await mock.api('/v1/orgs/org-acme/fleet/machines/actions', 'POST', {query: 'pool:laptops state:online', action: 'pause'});
    expect(res.affected).toBe(before.total);
    expect((await mock.api('/v1/orgs/org-acme/fleet/machines?q=pool:laptops%20state:paused&limit=1')).total).toBeGreaterThanOrEqual(before.total);
    await mock.api('/v1/orgs/org-acme/fleet/machines/actions', 'POST', {query: 'pool:laptops state:paused', action: 'resume'});
    expect((await mock.api('/v1/orgs/org-acme/fleet/machines?q=pool:laptops%20state:paused&limit=1')).total).toBe(0);
  });

  it('takes the fleet off a machine when its person sits down', async () => {
    const mock = createMock({now: NOW});
    const {rows} = await mock.api('/v1/orgs/org-acme/fleet/machines?q=pool:berlin%20is:busy&limit=1');
    mock.sim.setPerson('org-acme', rows[0].id, true);
    const {machine} = await mock.api(`/v1/orgs/org-acme/fleet/machines/${rows[0].id}`);
    expect(machine.presence).toBe('yielding');
    expect(machine.alloc.fleet).toBe(0);
    expect(machine.alloc.person).toBeGreaterThan(0);
  });
});

describe('limits and seats in the sample organization', () => {
  it('previews a seat change before applying it, and refuses to go below the seats in use', async () => {
    const mock = createMock({now: NOW});
    const billing = await mock.api('/v1/orgs/org-kiln/billing');
    const {preview} = await mock.api('/v1/orgs/org-kiln/billing/seats', 'POST', {seats: billing.seats.purchased + 4});
    expect(preview.delta).toBe(4);
    expect(preview.dueNow).toBeGreaterThan(0);
    expect((await mock.api('/v1/orgs/org-kiln/billing')).seats.purchased).toBe(billing.seats.purchased);
    await expect(mock.api('/v1/orgs/org-kiln/billing/seats', 'POST', {seats: 1})).rejects.toMatchObject({status: 409, code: 'seats-in-use'});
  });

  it('records a change to the organization limit with its old and new value', async () => {
    const mock = createMock({now: NOW});
    const before = await mock.api('/v1/orgs/org-acme/budgets');
    const after = await mock.api('/v1/orgs/org-acme/budgets', 'PUT', {org: {limit: before.org.limit + 100000}});
    expect(after.org.limit).toBe(before.org.limit + 100000);
    expect(after.history[0].change).toBe('Organization limit');
    expect(after.history).toHaveLength(before.history.length + 1);
  });

  it('keeps an organization from losing its last owner', async () => {
    const mock = createMock({now: NOW});
    const {members} = await mock.api('/v1/orgs/org-kiln/people');
    const owner = members.find(m => m.role === 'owner');
    await expect(mock.api(`/v1/orgs/org-kiln/people/${owner.userId}`, 'PATCH', {role: 'member'})).rejects.toMatchObject({code: 'last-owner'});
  });
});

describe('default policies and routing', () => {
  it('step aside fast and return slowly on shared workstations', () => {
    const shared = DEFAULT_POLICIES().find(p => p.id === 'pol-shared');
    expect(shared.whenActive.mode).toBe('yield');
    expect(shared.whenActive.pauseWithinMs).toBeLessThanOrEqual(100);
    expect(shared.whenActive.resumeAfterMin * 60).toBeGreaterThan(shared.whenActive.freeGpuWithinSec);
    expect(shared.limits.cpu).toBeLessThan(shared.schedule.offHoursLimit);
  });

  it('never send private work to a cloud model, and check that rule first', () => {
    const routing = DEFAULT_ROUTING();
    expect(routing.rules[0].to).toBe('local-only');
    expect(routing.rules.at(-1).when).toBe('any');
  });
});

describe('the sample staff API for the older sections answers in the real API shapes', () => {
  const fresh = () => createMock({now: NOW});
  const UUIDISH = /^\d{4}-\d\d-\d\dT[\d:.]+Z:.+$/;

  it('says who the caller is, and lists members under "members"', async () => {
    const mock = fresh();
    expect(await mock.api('/v1/staff/me')).toEqual({id: 'user-philip', email: 'philip@nekkolabs.com', role: 'admin'});
    const {members} = await mock.api('/v1/staff/members');
    expect(members.map(m => m.email)).toContain('philip@nekkolabs.com');
    expect(members[0]).toEqual(expect.objectContaining({id: expect.any(String), role: expect.any(String), created_at: expect.any(String)}));
    expect(await mock.api('/v1/staff/members/user-davide', 'PATCH', {role: 'admin'})).toEqual({id: 'user-davide', role: 'admin'});
    await expect(mock.api('/v1/staff/members/user-philip', 'PATCH', {role: 'staff'})).rejects.toMatchObject({status: 409, code: 'cannot-demote-self'});
  });

  it('pages signups with a "<timestamp>:<id>" cursor and filters like the API', async () => {
    const mock = fresh();
    const first = await mock.api('/v1/staff/signups?limit=5');
    expect(first.rows).toHaveLength(5);
    expect(first.total).toBe(18);
    expect(first.nextCursor).toMatch(UUIDISH);
    expect(first.rows[0]).toEqual(expect.objectContaining({marketing_opt_in: expect.any(Boolean), early_access: expect.any(Boolean), list: 'beta'}));
    const seen = new Set(first.rows.map(r => r.id));
    let cursor = first.nextCursor;
    while (cursor) {
      const next = await mock.api('/v1/staff/signups?limit=5&cursor=' + encodeURIComponent(cursor));
      for (const r of next.rows) { expect(seen.has(r.id)).toBe(false); seen.add(r.id); }
      cursor = next.nextCursor;
    }
    expect(seen.size).toBe(18);
    const marketing = await mock.api('/v1/staff/signups?marketing=true');
    expect(marketing.rows.every(r => r.marketing_opt_in)).toBe(true);
    const invited = await mock.api('/v1/staff/signups?status=confirmed&limit=1');
    const res = await mock.api('/v1/staff/signups/invite', 'POST', {ids: [invited.rows[0].id, 'nope']});
    expect(res).toEqual({invited: 1, skipped: 1, errors: []});
  });

  it('answers users and one user the way the API does', async () => {
    const mock = fresh();
    const {rows, total} = await mock.api('/v1/staff/users');
    expect(total).toBe(rows.length);
    expect(rows[0]).toEqual(expect.objectContaining({devices_count: expect.any(Number), last_seen_at: expect.any(String)}));
    expect(rows[0]).not.toHaveProperty('device_count');
    expect(rows[0]).not.toHaveProperty('last_country');
    const one = await mock.api('/v1/staff/users/' + rows[0].id);
    expect(one.audit[0]).toEqual({action: 'view_user', actor: 'philip@nekkolabs.com', at: expect.any(String)});
    expect(typeof one.has_pending_invite).toBe('boolean');
    await expect(mock.api('/v1/staff/users/nobody')).rejects.toMatchObject({status: 404});
  });

  it('lists feedback by received_on and message_preview, with the detail, screenshots and replies apart', async () => {
    const mock = fresh();
    const list = await mock.api('/v1/staff/feedback');
    expect(list.rows[0]).toEqual({id: expect.any(String), received_on: expect.stringMatching(/^\d{4}-\d\d-\d\d$/), app: expect.any(String), app_version: '0.11.2', message_preview: expect.any(String), status: expect.any(String), assignee_id: null, has_screenshots: true});
    expect(list.total).toBe(8);
    expect((await mock.api('/v1/staff/feedback?assignee=unassigned')).rows.every(r => r.assignee_id === null)).toBe(true);
    expect((await mock.api('/v1/staff/feedback?status=closed')).rows).toHaveLength(1);
    const detail = await mock.api('/v1/staff/feedback/' + list.rows[0].id);
    expect(detail.app_info).toEqual(expect.objectContaining({app: expect.any(String), version: '0.11.2'}));
    expect(detail.screenshots).toEqual([{position: 0, type: 'image/png'}, {position: 1, type: 'image/png'}]);
    expect(detail.replies).toEqual([]);
    const shot = await mock.api(`/v1/staff/feedback/${detail.id}/screenshots/0/url`);
    expect(shot.url).toMatch(/^data:image\/svg\+xml/);
    expect(await mock.api('/v1/staff/feedback/' + detail.id, 'PATCH', {status: 'triaged', internal_notes: 'Looked at it.'})).toEqual({});
    expect(await mock.api('/v1/staff/feedback/' + detail.id, 'GET')).toEqual(expect.objectContaining({status: 'triaged', internal_notes: 'Looked at it.'}));
    expect(await mock.api(`/v1/staff/feedback/${detail.id}/reply`, 'POST', {to: 'reader@example.com', subject: 'Re: hi', body: 'Thanks.'})).toEqual({sent: true});
    const replied = await mock.api('/v1/staff/feedback/' + detail.id);
    expect(replied.status).toBe('replied');
    expect(replied.replies[0]).toEqual(expect.objectContaining({sent_to: 'reader@example.com', sent_by: 'philip@nekkolabs.com', subject: 'Re: hi'}));
    await expect(mock.api(`/v1/staff/feedback/${detail.id}/reply`, 'POST', {to: 'nope', body: 'x'})).rejects.toMatchObject({status: 400, code: 'invalid-email'});
  });

  it('keeps outreach contacts without notes in the list, and refuses a duplicate', async () => {
    const mock = fresh();
    const list = await mock.api('/v1/staff/outreach/contacts');
    expect(list.total).toBe(4);
    expect(list.rows[0]).not.toHaveProperty('notes');
    expect(list.rows[0]).toEqual(expect.objectContaining({last_contact_at: expect.any(String), next_step: expect.any(String)}));
    const made = await mock.api('/v1/staff/outreach/contacts', 'POST', {name: 'Rosa Quill', email: 'rosa@example.com', type: 'creator'});
    expect(made).toEqual(expect.objectContaining({name: 'Rosa Quill', status: 'active', next_step: null}));
    await expect(mock.api('/v1/staff/outreach/contacts', 'POST', {name: 'Rosa Again', email: 'ROSA@example.com', type: 'creator'})).rejects.toMatchObject({status: 409, code: 'duplicate'});
    const edited = await mock.api('/v1/staff/outreach/contacts/' + made.id, 'PATCH', {status: 'paused'});
    expect(edited.status).toBe('paused');
    const imported = await mock.api('/v1/staff/outreach/contacts/import', 'POST', {file: 'name,email,type\nIvo,ivo@example.com,press\nBad,nope,press\n'});
    expect(imported).toEqual({imported: 1, skipped: 0, errors: [{row: 3, reason: 'invalid email'}]});
    expect(await mock.api('/v1/staff/outreach/contacts/' + made.id, 'DELETE')).toBeNull();
  });

  it('lists newsletters without bodies, and gives the body from the single newsletter', async () => {
    const mock = fresh();
    const list = await mock.api('/v1/staff/newsletters');
    expect(list).not.toHaveProperty('total');
    expect(list.rows[0]).toEqual(expect.objectContaining({created_by: 'philip@nekkolabs.com', sent_count: 0, finished_at: null}));
    expect(list.rows[0]).not.toHaveProperty('body_md');
    const draft = list.rows.find(n => n.status === 'draft');
    expect((await mock.api('/v1/staff/newsletters/' + draft.id)).body_md).toMatch(/Fleet management/);
    const made = await mock.api('/v1/staff/newsletters', 'POST', {subject: 'Hello', body_md: 'World'});
    expect(made).toEqual(expect.objectContaining({status: 'draft', subject: 'Hello', body_md: 'World'}));
    expect(await mock.api(`/v1/staff/newsletters/${made.id}/test-send`, 'POST')).toEqual({sent: true, to: 'philip@nekkolabs.com'});
    expect(await mock.api(`/v1/staff/newsletters/${made.id}/send`, 'POST')).toEqual({id: made.id, status: 'sending', total_count: 1840});
    await expect(mock.api(`/v1/staff/newsletters/${made.id}`, 'PATCH', {subject: 'Late'})).rejects.toMatchObject({status: 409, code: 'not-draft'});
  });

  it('holds notification preferences as {events, emailDigest} and devices as {subscriptions}', async () => {
    const mock = fresh();
    const prefs = await mock.api('/v1/staff/notifications/prefs');
    expect(prefs).toEqual({events: expect.any(Object), emailDigest: true});
    const saved = await mock.api('/v1/staff/notifications/prefs', 'PUT', {events: {...prefs.events, feedback_received: false}, emailDigest: false});
    expect(saved.emailDigest).toBe(false);
    expect((await mock.api('/v1/staff/notifications/prefs')).events.feedback_received).toBe(false);
    expect(await mock.api('/v1/staff/notifications/defaults')).toEqual({events: expect.any(Object), emailDigest: true});
    const {subscriptions} = await mock.api('/v1/staff/push/subscriptions');
    expect(subscriptions[0]).toEqual({id: expect.any(String), label: 'fcm.googleapis.com', created_at: expect.any(String)});
    expect(await mock.api('/v1/staff/push/subscriptions/' + subscriptions[0].id, 'DELETE')).toBeNull();
    expect((await mock.api('/v1/staff/push/subscriptions')).subscriptions).toEqual([]);
  });

  it('pages the audit log with a plain id cursor and filters by action', async () => {
    const mock = fresh();
    const page = await mock.api('/v1/staff/audit?limit=3');
    expect(page.rows).toHaveLength(3);
    expect(page.rows[0]).toEqual(expect.objectContaining({id: expect.any(String), actor_email: expect.any(String), action: expect.any(String), created_at: expect.any(String)}));
    expect(page.nextCursor).toBe(page.rows[2].id);
    const rest = await mock.api('/v1/staff/audit?limit=50&cursor=' + page.nextCursor);
    expect(rest.rows.every(r => Number(r.id) < Number(page.nextCursor))).toBe(true);
    expect((await mock.api('/v1/staff/audit?action=view_user')).rows.every(r => r.action === 'view_user')).toBe(true);
  });
});

describe('the older sections page', () => {
  it('uses no em dash anywhere', async () => {
    const {readFileSync} = await import('node:fs');
    const dir = new URL('.', import.meta.url);
    for (const name of ['legacy.js', '../app.js']) expect(readFileSync(new URL(name, dir), 'utf8'), name).not.toContain('—');
  });
});
