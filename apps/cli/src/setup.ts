import { existsSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { telemetryChoice, type AppSettings, type CatalogQuant, type LocalModel, type RecommendedOption } from '@nekko-agent/shared';
import type { Client } from './lib.js';
import { pickQuant, runtimeProvider, sizeText, waitForDownload } from './local-models.js';

/** Where setup talks to someone: the terminal, or a test. */
export interface SetupIo {
  /** Someone is there to answer. Without them setup never asks, downloads or turns anything on by itself. */
  interactive: boolean;
  ask(question: string): Promise<string>;
  say(line: string): void;
  progress(line: string): void;
}

export function terminalIo(): SetupIo {
  return {
    interactive: Boolean(process.stdin.isTTY && process.stderr.isTTY),
    ask: async (question) => {
      const rl = createInterface({ input: process.stdin, output: process.stderr });
      // Ctrl+D or a closed terminal answers nothing, rather than waiting forever.
      const closed = new Promise<string>((resolve) => rl.once('close', () => resolve('')));
      try {
        return (await Promise.race([rl.question(question), closed])).trim();
      } finally {
        rl.close();
      }
    },
    say: (line) => void process.stderr.write(`${line}\n`),
    progress: (line) => void process.stderr.write(`\r${line}`),
  };
}

export const SETUP_HINT = 'Run "nekko-agent setup" in a terminal to choose one';
const WEB_UI = 'To use an online provider instead, add it in the browser: npx nekko-agent-local-web-ui';

export interface SetupOptions {
  /** `owner/repo` on Hugging Face, or the id of a downloaded model: use it without asking. */
  model?: string;
  quant?: string;
  /** Take the recommended model without asking. */
  yes?: boolean;
  /** This computer's own data folder, not a server or the running app: the reports question is ours to ask. */
  askReports?: boolean;
}

const yes = (answer: string, fallback: boolean) => (answer ? /^y(es)?$/i.test(answer) : fallback);
const chats = (m: LocalModel) => !m.modality || ['chat', 'vision', 'unknown'].includes(m.modality);

/** The engine's picks for chat and for code on this computer, one line per model. */
async function recommendedPicks(client: Client): Promise<RecommendedOption[]> {
  const { tasks } = await client.machineRecommendations();
  const picks = ['chat', 'code'].flatMap((task) => tasks.find((t) => t.task === task)?.pick ?? []).filter((p) => p.fit !== 'tooBig');
  return picks.filter((p, i) => picks.findIndex((q) => q.repo === p.repo && q.downloadLabel === p.downloadLabel) === i);
}

function describe(p: RecommendedOption): string {
  const speed = p.speed ? `, about ${Math.round(p.speed.averageTokensPerSecond ?? p.speed.tokensPerSecond)} tokens a second here` : '';
  return `${p.name} (${sizeText(p.downloadBytes)} download${speed})`;
}

async function finished(client: Client, io: SetupIo, what: string, started: { ok: boolean; message: string; jobId?: string }): Promise<void> {
  if (!started.ok) throw new Error(started.message);
  const last = await waitForDownload(client, started.jobId, (line) => io.progress(line));
  if (started.jobId) io.say('');
  if (last && last.state !== 'done') throw new Error(`${what} ${last.state}${last.message ? `: ${last.message}` : ''}. Run "nekko-agent setup" to try again.`);
}

/**
 * Slim Linux images (`node:22-slim`) come without a certificate store. npm
 * brings its own, so the install works and then every download here fails.
 */
export function missingCertificates(platform = process.platform, env = process.env, exists: (path: string) => boolean = existsSync): boolean {
  if (platform !== 'linux' || env.SSL_CERT_FILE || env.SSL_CERT_DIR) return false;
  return !['/etc/ssl/certs', '/etc/ssl/cert.pem', '/etc/pki/tls/certs', '/etc/pki/ca-trust'].some((path) => exists(path));
}

/** Download the engine if this computer has none, then the model, and return its id in the library. */
async function fetchModel(client: Client, io: SetupIo, repo: string, label?: string): Promise<string> {
  const model = await client.engineCatalogModel(repo);
  if (!model && missingCertificates()) {
    throw new Error('Nothing can be downloaded: this system has no certificates to check a secure connection with. Install ca-certificates, and libgomp1 to run models (Debian and Ubuntu: apt-get install -y ca-certificates libgomp1), then try again.');
  }
  if (!model) throw new Error(`Could not read "${repo}" from Hugging Face. Check the name and your connection, then try again. To look for a model: nekko-agent local search <words>`);
  const quant: CatalogQuant = pickQuant(model, label);
  if (!(await client.engineStatus()).install.binPath) {
    io.say('Downloading the engine that runs models on this computer...');
    await finished(client, io, 'The engine download', await client.engineInstall());
  }
  io.say(`Downloading ${model.name}...`);
  await finished(client, io, 'The model download', await client.engineDownloadModel(model.id, quant.label));
  const file = quant.file.split('/').at(-1)!;
  const found = (await client.engineModels()).find((m) => m.path.replace(/\\/g, '/').endsWith(`/${file}`));
  if (!found) throw new Error(`${model.name} was downloaded, but the engine does not list it yet. Run "nekko-agent local list".`);
  return found.id;
}

/** Which model to use: the one named, one already downloaded, or a recommended one. Null when they chose none. */
async function chooseModel(client: Client, io: SetupIo, opts: SetupOptions): Promise<string | null> {
  const library = (await client.engineModels()).filter(chats);
  if (opts.model) return library.find((m) => m.id === opts.model)?.id ?? fetchModel(client, io, opts.model, opts.quant);
  const picks = library.length ? [] : await recommendedPicks(client);
  const rows = library.length ? library.map((m) => `${m.name} (already downloaded)`) : picks.map(describe);
  if (!rows.length) {
    io.say(`No recommended model fits this computer. Look for a smaller one with: nekko-agent local search <words>\n${WEB_UI}`);
    return null;
  }
  io.say(library.length ? 'Models on this computer:' : 'Recommended for this computer. It runs here, so what you send stays here:');
  rows.forEach((row, i) => io.say(`  ${i + 1}. ${row}`));
  let chosen = 0;
  if (!opts.yes) {
    if (!io.interactive) {
      io.say(`\nTo use the first one: nekko-agent setup --yes\n${WEB_UI}`);
      return null;
    }
    for (;;) {
      const answer = await io.ask(`\nWhich one? Enter for 1, or s to skip: `);
      if (/^s(kip)?$/i.test(answer)) {
        io.say(WEB_UI);
        return null;
      }
      chosen = answer ? Number(answer) - 1 : 0;
      if (rows[chosen]) break;
      io.say(`Type a number from 1 to ${rows.length}.`);
    }
  }
  return library.length ? library[chosen].id : fetchModel(client, io, picks[chosen].repo, picks[chosen].downloadLabel);
}

/** Turn usage and crash reports on or off, and say what is so now. */
export async function setReports(client: Client, io: SetupIo, on: boolean): Promise<void> {
  await client.updateSettings({ telemetry: telemetryChoice(on) });
  io.say(on ? 'Usage reports are on. Thank you. Turn them off any time: nekko-agent reports off' : 'Usage reports are off.');
}

/**
 * Asked once, only of a person at a terminal, and off unless they say yes:
 * nobody saw the app's own setup page here.
 */
async function askReports(client: Client, io: SetupIo, settings: AppSettings): Promise<void> {
  if (!io.interactive || settings.telemetry?.enabled !== undefined) return;
  io.say(
    '\nHelp improve Nekko Agent? Usage and crash reports carry a random id, your approximate location and time zone,\n' +
      'the version, your hardware, and which features and models you use. Never your chats, prompts, files or replies.\n' +
      'Everything they hold: https://nekkoagent.com/docs/usage-reports',
  );
  await setReports(client, io, yes(await io.ask('Send reports? [y/N] '), false));
}

/** First run in a terminal: a model to talk to, then the reports question. True when a model is ready. */
export async function runSetup(client: Client, io: SetupIo, opts: SetupOptions = {}): Promise<boolean> {
  const settings = await client.getSettings();
  let modelId = opts.model ? undefined : settings.defaultModelId;
  if (modelId) {
    io.say(`Ready: new chats use ${modelId}. To change it: nekko-agent setup --model <owner/repo>`);
  } else {
    modelId = (await chooseModel(client, io, opts)) ?? undefined;
    if (modelId) {
      await client.updateSettings({ defaultProviderId: runtimeProvider(settings.providers).id, defaultModelId: modelId });
      io.say(`Ready: new chats use ${modelId}.`);
    }
  }
  if (opts.askReports && !opts.yes) await askReports(client, io, settings);
  if (modelId) io.say('\nTry it: nekko-agent chat "What can you do?" --new');
  return Boolean(modelId);
}
