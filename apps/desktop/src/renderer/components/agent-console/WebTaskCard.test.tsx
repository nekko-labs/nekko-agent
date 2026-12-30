import { expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { WebTaskAsk } from '@nekko-agent/shared';
import { WebTaskCard, declineReasonsFor, handleWebTaskKey, webTaskKeyApproves, webTaskWords } from './WebTaskCard.js';
import { decideWebTask } from './approval-decision.js';

const render = (ask: WebTaskAsk) => renderToStaticMarkup(<WebTaskCard ask={ask} reason="the sentence" onChoose={vi.fn()} />);
const task: WebTaskAsk = { kind: 'task', goal: 'Get November’s invoices', sites: ['fly.io', 'vercel.com'] };
const pay: WebTaskAsk = { kind: 'stop', stop: 'pay', host: 'fly.io', step: 'click "Pay $11.40 now"' };
const pdf: WebTaskAsk = { kind: 'download', name: 'invoice.pdf', host: 'fly.io', bytes: 120_000, safe: true, folder: '/Users/me/taxes', rule: true };

it('shows a task with its goal, its sites and what still asks', () => {
  const html = render(task);
  expect(html).toContain('data-web-task-card="task"');
  expect(html).toContain('Get November’s invoices');
  expect(html).toContain('fly.io');
  expect(html).toContain('vercel.com');
  expect(html).toContain('still asks before paying');
  expect(html).toContain('Start');
  expect(html).not.toContain('Allow all');
});

it('shows a stop with the exact step and offers the reasons for a no', () => {
  const html = render(pay);
  expect(html).toContain('data-web-task-card="stop-pay"');
  expect(html).toContain('This would spend money');
  expect(html).toContain('click &quot;Pay $11.40 now&quot;');
  expect(html).toContain('Allow this payment');
  expect(html).toContain('Skip this step');
  for (const key of ['not_asked', 'wrong_item', 'do_it_myself', 'not_now', 'no_trust']) expect(html).toContain(`data-decline-reason="${key}"`);
  expect(html).not.toContain('Allow all');
});

it('says when the other site is one the browser is signed in to', () => {
  expect(render({ kind: 'stop', stop: 'site', host: 'mail.example', step: 'navigate', signedIn: true })).toContain('browser is signed in there');
  expect(render({ kind: 'stop', stop: 'site', host: 'docs.example', step: 'navigate' })).not.toContain('signed in there');
});

it('offers the standing download choices only for a file they can cover', () => {
  const safe = render(pdf);
  expect(safe).toContain('invoice.pdf');
  expect(safe).toContain('118 KB');
  expect(safe).toContain('/Users/me/taxes');
  expect(safe).toContain('data-download-always="site"');
  expect(safe).toContain('data-download-always="safe"');
  const program = render({ ...pdf, name: 'setup.exe', safe: false, rule: false });
  expect(program).not.toContain('data-download-always');
  expect(program).toContain('always asks before saving it');
});

it('hands over to sign in without asking why not', () => {
  const html = render({ kind: 'sign_in', host: 'fly.io' });
  expect(html).toContain('Sign in to fly.io');
  expect(html).toContain('Nekko cannot see the page');
  expect(html).not.toContain('data-decline-reason');
});

it('never approves paying or a password from one keypress', () => {
  const choose = vi.fn();
  const preventDefault = vi.fn();
  expect(webTaskKeyApproves(pay)).toBe(false);
  expect(webTaskKeyApproves({ kind: 'stop', stop: 'password', host: 'a.com', step: 'type' })).toBe(false);
  handleWebTaskKey({ key: 'y', preventDefault }, pay, choose);
  expect(choose).not.toHaveBeenCalled();
  handleWebTaskKey({ key: 'Escape', preventDefault }, pay, choose);
  expect(choose).toHaveBeenLastCalledWith({ ok: false });
  handleWebTaskKey({ key: 'y', preventDefault }, task, choose);
  expect(choose).toHaveBeenLastCalledWith({ ok: true });
});

it('names the computer the step would run on', () => {
  expect(webTaskWords(pay, 'Studio Mac').yes).toBe('Allow this payment on Studio Mac');
});

it('sends a yes, a no with its reason, and saves a standing choice before releasing the download', async () => {
  const calls: string[] = [];
  const api = {
    approveTool: vi.fn(async (...args: unknown[]) => { calls.push(`approve ${JSON.stringify(args.slice(2))}`); }),
    updateSettings: vi.fn(async (patch: unknown) => { calls.push(`settings ${JSON.stringify(patch)}`); return { webTaskDownloads: { sites: ['fly.io'] } } as never; }),
  };
  expect(await decideWebTask(api, 's', 'c', { ok: true }, pay, undefined)).toEqual({ settings: null });
  await decideWebTask(api, 's', 'c', { ok: false, reason: 'wrong_item' }, pay, undefined);
  await decideWebTask(api, 's', 'c', { ok: false }, pay, undefined);
  const saved = await decideWebTask(api, 's', 'c', { ok: true, always: 'site' }, pdf, { safeFiles: false });
  expect(saved.settings).toEqual({ webTaskDownloads: { sites: ['fly.io'] } });
  // A standing choice is never saved for a prompt that cannot have one.
  await decideWebTask(api, 's', 'c', { ok: true, always: 'safe' }, { ...pdf, rule: false }, undefined);
  await decideWebTask(api, 's', 'c', { ok: true, always: 'safe' }, pay, undefined);
  expect(calls).toEqual([
    'approve [true]',
    'approve [false,{"via":"this computer","reason":"wrong_item"}]',
    'approve [false]',
    'settings {"webTaskDownloads":{"safeFiles":false,"sites":["fly.io"]}}',
    'approve [true]',
    'approve [true]',
    'approve [true]',
  ]);
});

it('offers only the reasons that can be true of the prompt', () => {
  expect(declineReasonsFor(pay)).toHaveLength(5);
  expect(declineReasonsFor({ kind: 'stop', stop: 'send', host: 'a.com', step: 'click' })).not.toContain('wrong_item');
  expect(declineReasonsFor(task)).toEqual(['not_asked', 'do_it_myself', 'no_trust']);
  expect(declineReasonsFor(pdf)).toEqual(['not_asked', 'not_now', 'no_trust']);
  expect(declineReasonsFor({ kind: 'sign_in', host: 'fly.io' })).toEqual([]);
  expect(render(task)).not.toContain('data-decline-reason="wrong_item"');
});
