import { afterEach, describe, expect, it } from 'vitest';
import { generateKeyPairSync, sign } from 'node:crypto';
import { createServer } from 'node:http';
import { connect as dial, createServer as listen, type AddressInfo, type Socket } from 'node:net';
import { once } from 'node:events';
import type { PushSender } from './push.js';
import { peersFromEnv } from './peers.js';
import { buildRelay, type RelayOptions } from './server.js';
import type { Ticket } from './ticket.js';

/** Two relay machines on real sockets, with a stand-in for Fly's proxy that follows `fly-replay`. */

const SECRET = 's'.repeat(32);
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const ticket = (p: Partial<Ticket>) => {
  const now = Math.floor(Date.now() / 1000);
  const body = `nkr1.${Buffer.from(JSON.stringify({ v: 1, acct: 'acct', plan: 'pro', iat: now, exp: now + 3600, ...p })).toString('base64url')}`;
  return `${body}.${sign(null, Buffer.from(body), privateKey).toString('base64url')}`;
};

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) await f();
});

const machines = new Map<string, number>();
async function machine(id: string, opts: RelayOptions = {}) {
  const relay = buildRelay({
    allowUnauthenticated: true,
    ticketKey: publicKey,
    ...opts,
    peers: {
      self: id, secret: SECRET, pollMs: 20, beatMs: 50, graceMs: 200,
      list: async () => [...machines].map(([id, port]) => ({ id, url: `ws://127.0.0.1:${port}/peer` })),
      ...opts.peers,
    },
  });
  await relay.peers!.start(1000);
  await relay.app.listen({ port: 0, host: '127.0.0.1' });
  const port = (relay.app.server.address() as AddressInfo).port;
  machines.set(id, port);
  const stop = async () => {
    if (!machines.delete(id)) return;
    await relay.app.close();
  };
  cleanup.push(stop);
  return { ...relay, id, port, stop, base: `http://127.0.0.1:${port}` };
}

/** Fly's proxy, for a client nearest to `nearest`: passes the request on, and once more to the machine a `fly-replay` names. */
async function proxy(nearest: string) {
  const hops: string[] = [];
  const server = createServer();
  server.on('upgrade', (req, client) => {
    const send = (id: string, extra: string) => {
      hops.push(id);
      const up = dial(machines.get(id)!, '127.0.0.1', () => {
        const headers = req.rawHeaders.reduce((s, v, i) => s + v + (i % 2 ? '\r\n' : ': '), '');
        up.write(`${req.method} ${req.url} HTTP/1.1\r\n${headers}${extra}\r\n`);
      });
      up.on('error', () => client.destroy());
      client.on('error', () => up.destroy());
      up.once('data', (head) => {
        const to = /^fly-replay: instance=([^;\r]+)/im.exec(head.toString('latin1'));
        if (to) {
          up.destroy();
          return send(to[1], `fly-replay-src: instance=${id}\r\n`);
        }
        client.write(head);
        up.pipe(client).pipe(up);
      });
    };
    send(nearest, '');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  cleanup.push(() => { server.close(); server.closeAllConnections(); });
  return { url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}`, hops };
}

async function open(url: string, headers: Record<string, string> = {}) {
  const ws = new (WebSocket as any)(url, { headers }) as WebSocket;
  cleanup.push(() => ws.close());
  const got: any[] = [];
  ws.addEventListener('message', (ev) => got.push(JSON.parse(String(ev.data))));
  const closed = new Promise<{ code: number; reason: string }>((r) => ws.addEventListener('close', (e) => r({ code: e.code, reason: e.reason })));
  await new Promise((r) => { ws.addEventListener('open', r); ws.addEventListener('close', r); });
  return {
    ws, got, closed,
    send: (o: unknown) => ws.send(JSON.stringify(o)),
    has: (o: object) => until(() => got.some((m) => Object.entries(o).every(([k, v]) => JSON.stringify(m[k]) === JSON.stringify(v)))),
  };
}
async function until(ok: () => boolean) {
  for (let i = 0; i < 200; i++) {
    if (ok()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('timed out');
}
const room = (code: string, role: string, extra = '') => `/relay?room=${code}&role=${role}&key=k${extra}`;
const linked = (...ms: Awaited<ReturnType<typeof machine>>[]) =>
  until(() => ms.every((m) => ms.every((o) => o === m || [...(m.peers as any).links].some(([id, l]: any) => id === o.id && l.synced && l.ws))));

describe('a relay on two machines', () => {
  it('takes a phone to the machine its computer is on, and carries both ways', async () => {
    const [us, tokyo] = [await machine('us'), await machine('tokyo')];
    await linked(us, tokyo);
    const computer = await open(`ws://127.0.0.1:${us.port}${room('r1', 'agent')}`);
    await until(() => tokyo.peers!.home('r1', null) === 'us');
    const near = await proxy('tokyo');
    const phone = await open(near.url + room('r1', 'client'));
    expect(near.hops).toEqual(['tokyo', 'us']);
    await phone.has({ type: 'agent-online' });
    phone.send({ enc: 'question' });
    await computer.has({ type: 'c', data: '{"enc":"question"}' });
    computer.send({ type: 'd', cid: computer.got.find((m) => m.type === 'client-open')!.cid, data: '{"enc":"answer"}' });
    await phone.has({ enc: 'answer' });
    expect(tokyo.rooms.size).toBe(0);
  });

  it('brings a computer back to the machine that remembers its phones', async () => {
    const [us, tokyo] = [await machine('us'), await machine('tokyo')];
    await linked(us, tokyo);
    const computer = await open(`ws://127.0.0.1:${us.port}${room('r1', 'agent')}`);
    const phone = await open(`ws://127.0.0.1:${us.port}${room('r1', 'client')}`);
    computer.ws.close();
    await phone.has({ type: 'agent-offline' });
    await until(() => [...tokyo.peers!.rooms()].some(([, f]) => !f.agent));
    const near = await proxy('tokyo');
    await open(near.url + room('r1', 'agent'));
    expect(near.hops).toEqual(['tokyo', 'us']);
    await phone.has({ type: 'agent-online' });
  });

  it('answers room presence for a room another machine holds with a hand-over, once', async () => {
    const [us, tokyo] = [await machine('us'), await machine('tokyo')];
    await linked(us, tokyo);
    await open(`ws://127.0.0.1:${us.port}${room('r1', 'agent')}`);
    await until(() => tokyo.peers!.home('r1', null) === 'us');
    const ask = (h = {}) => fetch(`${tokyo.base}/room-presence?room=r1`, { headers: { 'x-nekko-room-key': 'k', ...h } });
    expect((await ask()).headers.get('fly-replay')).toBe('instance=us;timeout=5s;fallback=force_self');
    const failed = await ask({ 'fly-replay-failed': 'instance=us;reason=timeout' });
    expect(failed.headers.get('fly-replay')).toBeNull();
    expect(await failed.json()).toEqual({ online: false });
  });

  it('refuses an address that dials too often, and only that one', async () => {
    const { app } = buildRelay({ allowUnauthenticated: true, behindFly: true, limits: { dialsPerMin: 2 } });
    await app.listen({ port: 0, host: '127.0.0.1' });
    const port = (app.server.address() as AddressInfo).port;
    const answer = async (ip: string) => {
      const s = dial(port, '127.0.0.1');
      s.write(`GET ${room('r1', 'agent')} HTTP/1.1\r\nhost: x\r\nfly-client-ip: ${ip}\r\nconnection: upgrade\r\nupgrade: websocket\r\nsec-websocket-key: ${'a'.repeat(22)}==\r\nsec-websocket-version: 13\r\n\r\n`);
      const [first] = await once(s, 'data');
      const status = String(first).split(' ')[1];
      if (status === '429') await once(s, 'end');
      s.destroy();
      return status;
    };
    try {
      expect([await answer('1.1.1.1'), await answer('1.1.1.1'), await answer('1.1.1.1'), await answer('2.2.2.2')]).toEqual(['101', '101', '429', '101']);
    } finally {
      await app.close();
    }
  });

  it('ends the socket it handed over', async () => {
    const [us, tokyo] = [await machine('us'), await machine('tokyo')];
    await linked(us, tokyo);
    await open(`ws://127.0.0.1:${us.port}${room('r1', 'agent')}`);
    await until(() => tokyo.peers!.home('r1', null) === 'us');
    const s = dial(tokyo.port, '127.0.0.1');
    s.write(`GET ${room('r1', 'client')} HTTP/1.1\r\nhost: x\r\nconnection: upgrade\r\nupgrade: websocket\r\nsec-websocket-key: ${'a'.repeat(22)}==\r\nsec-websocket-version: 13\r\n\r\n`);
    let text = '';
    s.on('data', (d) => { text += d; });
    await once(s, 'end');
    expect(text).toMatch(/^fly-replay: instance=us/m);
  });

  it('serves a room itself once the machine that held it is gone', async () => {
    const [us, tokyo] = [await machine('us'), await machine('tokyo')];
    await linked(us, tokyo);
    await open(`ws://127.0.0.1:${us.port}${room('r1', 'agent')}`);
    await until(() => tokyo.peers!.home('r1', null) === 'us');
    await us.stop();
    await until(() => tokyo.peers!.home('r1', null) === null);
    const near = await proxy('tokyo');
    await open(near.url + room('r1', 'agent'));
    const phone = await open(near.url + room('r1', 'client'));
    await phone.has({ type: 'agent-online' });
    expect(near.hops).toEqual(['tokyo', 'tokyo']);
  });

  it('does not pile up sockets to a machine that is frozen', async () => {
    const open = new Set<Socket>();
    let dials = 0;
    // Accepts and never answers, as the kernel does for a stopped process.
    const frozen = listen((s) => {
      dials++;
      open.add(s.on('close', () => open.delete(s)).on('error', () => {}).resume());
    });
    await new Promise<void>((r) => frozen.listen(0, '127.0.0.1', r));
    machines.set('frozen', (frozen.address() as AddressInfo).port);
    cleanup.push(() => { machines.delete('frozen'); for (const s of open) s.destroy(); frozen.close(); });
    await machine('tokyo');
    // Node opens a spare connection after each one it gives up on, so two or three are open at any moment.
    // Sockets that were never closed would be about half of all the dials.
    await until(() => dials >= 20);
    expect(open.size).toBeLessThanOrEqual(4);
  });

  it('a machine that starts late knows the rooms before it takes a connection', async () => {
    const us = await machine('us');
    await open(`ws://127.0.0.1:${us.port}${room('r1', 'agent')}`);
    const tokyo = await machine('tokyo');
    expect(tokyo.peers!.home('r1', null)).toBe('us');
  });

  it('sends phones to dial again when their computer turns up on the other machine', async () => {
    const [us, tokyo] = [await machine('us'), await machine('tokyo')];
    await linked(us, tokyo);
    const computer = await open(`ws://127.0.0.1:${us.port}${room('r1', 'agent')}`);
    const phone = await open(`ws://127.0.0.1:${us.port}${room('r1', 'client')}`);
    computer.ws.close();
    await phone.has({ type: 'agent-offline' });
    // The hand-over failed, so the computer's connection stayed on this machine.
    await open(`ws://127.0.0.1:${tokyo.port}${room('r1', 'agent')}`, { 'fly-replay-failed': 'instance=us;reason=timeout' });
    expect(await phone.closed).toEqual({ code: 1012, reason: 'room moved' });
    await until(() => us.peers!.home('r1', null) === 'tokyo' && us.rooms.size === 0);
  });

  it('refuses the machines\' own socket to anyone else', async () => {
    const us = await machine('us');
    const ask = (headers: Record<string, string>) => us.app.inject({ url: '/peer', headers: { connection: 'upgrade', upgrade: 'websocket', ...headers } });
    expect((await ask({})).statusCode).toBe(404);
    expect((await ask({ authorization: 'Bearer nope' })).statusCode).toBe(404);
    expect((await ask({ authorization: `Bearer ${SECRET}`, 'fly-client-ip': '203.0.113.1' })).statusCode).toBe(404);
  });

  it('runs alone without Fly or the secret, and refuses a short one', () => {
    expect(peersFromEnv({}, 4400, SECRET)).toBeUndefined();
    expect(peersFromEnv({ FLY_MACHINE_ID: 'm', FLY_APP_NAME: 'a' }, 4400, undefined)).toBeUndefined();
    expect(() => peersFromEnv({ FLY_MACHINE_ID: 'm', FLY_APP_NAME: 'a' }, 4400, 'short')).toThrow(/32/);
  });
});

describe('an account on two machines', () => {
  const join = async (m: { port: number }, dev: string, kind = 'computer') => {
    const s = await open(`ws://127.0.0.1:${m.port}/account`);
    s.send({ type: 'auth', access: ticket({ scope: 'account', dev }), kind });
    await until(() => s.got.length > 0);
    return s;
  };

  it('shows devices, passes nudges and signals, and says when one leaves', async () => {
    const [us, tokyo] = [await machine('us', { presenceSecret: 'p' }), await machine('tokyo')];
    await linked(us, tokyo);
    const mac = await join(us, 'mac');
    await until(() => tokyo.peers!.devices('acct').has('mac'));
    const phone = await join(tokyo, 'phone', 'phone');
    expect(phone.got[0].devices).toEqual([{ dev: 'mac', kind: 'computer' }, { dev: 'phone', kind: 'phone' }]);
    await mac.has({ type: 'presence', dev: 'phone', kind: 'phone', online: true });

    mac.send({ type: 'nudge', topic: 'sync', rev: 7 });
    await phone.has({ type: 'nudge', topic: 'sync', rev: 7, from: 'mac' });
    phone.send({ type: 'signal', to: 'mac', data: 'sealed' });
    await mac.has({ type: 'signal', from: 'phone', data: 'sealed' });

    const presence = await fetch(`${us.base}/presence?acct=acct`, { headers: { authorization: 'Bearer p' } });
    expect(((await presence.json()) as any).online.acct.sort()).toEqual(['mac', 'phone']);

    phone.ws.close();
    await mac.has({ type: 'presence', dev: 'phone', online: false });
  });

  it('a device moving between machines never shows as offline', async () => {
    const [us, tokyo] = [await machine('us'), await machine('tokyo')];
    await linked(us, tokyo);
    const mac = await join(us, 'mac');
    const before = await join(us, 'phone', 'phone');
    await join(tokyo, 'phone', 'phone');
    await until(() => us.peers!.devices('acct').has('phone'));
    before.ws.close();
    await until(() => us.accounts.get('acct')?.size === 1);
    await new Promise((r) => setTimeout(r, 60));
    expect(mac.got.filter((m) => m.type === 'presence')).toEqual([{ type: 'presence', dev: 'phone', kind: 'phone', online: true }]);
  });

  it('devices on a machine that died go offline after the grace', async () => {
    const [us, tokyo] = [await machine('us'), await machine('tokyo')];
    await linked(us, tokyo);
    const mac = await join(us, 'mac');
    await join(tokyo, 'phone', 'phone');
    await mac.has({ type: 'presence', dev: 'phone', online: true });
    await tokyo.stop();
    await mac.has({ type: 'presence', dev: 'phone', online: false });
  });
});

it('counts an iPhone badge across computers on two machines', async () => {
  const badges: number[] = [];
  const pushSender: PushSender = { enabled: true, send: async () => {}, sendBadge: async (_t, badge) => void badges.push(badge) };
  const [us, tokyo] = [await machine('us', { pushSender }), await machine('tokyo', { pushSender })];
  await linked(us, tokyo);
  const deviceId = '11111111-1111-4111-8111-111111111111';
  const tags = ['a', 'b', 'c'].map((c) => c.repeat(32));
  const agents = [];
  for (const [m, code] of [[us, 'r1'], [tokyo, 'r2']] as const) {
    agents.push(await open(`ws://127.0.0.1:${m.port}${room(code, 'agent')}`));
    const phone = await open(`ws://127.0.0.1:${m.port}${room(code, 'client')}`);
    phone.send({ type: 'register-push', deviceId, token: 'ab'.repeat(16), platform: 'ios', badgeRooms: ['r1', 'r2'] });
    await phone.has({ type: 'push-registered' });
  }
  agents[0].send({ type: 'attention-snapshot', tags: tags.slice(0, 2) });
  await until(() => [...tokyo.peers!.rooms()].some(([, f]) => f.known && f.waiting === 2));
  expect(badges).toEqual([]); // the other computer hasn't said: no guess
  agents[1].send({ type: 'attention-snapshot', tags: tags.slice(2) });
  await until(() => badges.includes(3));
});
