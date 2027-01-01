// What `npm run dev` does with each line its children print (electron-vite,
// the app's main process, nekkod): which tag it gets in the monitor's log, or
// null for start-up chatter the box already covers ("Starting up Nekko
// Agent..." until the app reports in, then where it runs).

/** Start-up lines from electron-vite and nekkod that say nothing the box does not. */
const CHATTER = [
  /^dev server running for the electron renderer process at:?$/i,
  /^➜\s+(Local|Network):/,
  /^starting electron app\.*$/i,
  /^nekkod \S+ starting, pid \d+$/,
  /^vite v[\d.]+ building/i,
  /^build the electron (main|preload) process/i,
  /^electron (main|preload) (process )?built/i,
  /^transforming\.*$/i,
  /^✓ \d+ modules? transformed\.?$/,
  /^rendering chunks/i,
  /^computing gzip size/i,
  /^(out|dist)[\\/]\S+\s+[\d.,]+ kB/,
  /^✓ built in [\d.]+\s*m?s$/,
  /^\[nekko\] Press Enter or q to stop/,
];

/** A line that reports something going wrong. */
export function errorish(text) {
  return (/\b(error|exception|panic(ked)?|fatal|failed|crash(ed)?)\b/i.test(text) || /\b[A-Z]\w*(Error|Exception)\b/.test(text) || /\bexited \((?!0\))/.test(text)) && !/\b0 errors?\b|\bno errors?\b/i.test(text);
}

/**
 * @param {string} raw one line of a child's output
 * @returns {{ tag: string, text: string, level: 'info' | 'warn' | 'error' } | null}
 */
export function classifyDevLine(raw) {
  // eslint-disable-next-line no-control-regex
  const line = raw.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '').trimEnd();
  const text = line.trim();
  if (!text) return null;
  if (CHATTER.some((re) => re.test(text))) return null;
  const level = errorish(text) ? 'error' : /\bwarn(ing)?\b/i.test(text) ? 'warn' : 'info';
  let m = /^(?:\d{1,2}:\d{2}:\d{2}\s*(?:[AP]M)?\s*)?\[vite\]\s*(.*)$/i.exec(text);
  if (m) return { tag: 'vite', text: m[1], level };
  m = /^(engine|nekkod):\s*(.*)$/.exec(text);
  if (m) return { tag: 'engine', text: m[2], level: errorish(m[2]) ? 'error' : level };
  m = /^\[([\w.:-]{1,24})\]\s*(.*)$/.exec(text);
  if (m) return { tag: m[1].toLowerCase(), text: m[2], level: errorish(m[2]) ? 'error' : level };
  return { tag: 'app', text, level };
}
