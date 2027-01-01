/**
 * Pure helper functions for the admin dashboard.
 * No DOM, no fetch -- fully testable in a Node environment.
 */

/**
 * Convert a base64url-encoded string to a Uint8Array.
 * Used to convert the VAPID public key for push subscriptions.
 */
export function base64urlToUint8Array(base64urlString) {
  if (typeof base64urlString !== 'string') throw new TypeError('expected string');
  const padding = '='.repeat((4 - (base64urlString.length % 4)) % 4);
  const base64 = (base64urlString + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) output[i] = raw.charCodeAt(i);
  return output;
}

/**
 * Format an ISO date string to a readable date.
 * e.g. formatDate('2027-01-07T00:00:00Z') => 'Jan 7, 2027'
 */
export function formatDate(isoString) {
  if (!isoString) return '';
  try {
    return new Intl.DateTimeFormat('en', {year: 'numeric', month: 'short', day: 'numeric'})
      .format(new Date(isoString));
  } catch {
    return isoString;
  }
}

/**
 * Format an ISO date string as a relative "time ago" label.
 * e.g. formatRelative('2026-12-06T10:00:00Z') => '1 day ago'
 */
export function formatRelative(isoString) {
  if (!isoString) return '';
  try {
    const delta = Date.now() - new Date(isoString).getTime();
    const seconds = Math.floor(delta / 1000);
    if (seconds < 60) return 'just now';
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return minutes === 1 ? '1 minute ago' : `${minutes} minutes ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return hours === 1 ? '1 hour ago' : `${hours} hours ago`;
    const days = Math.floor(hours / 24);
    if (days < 30) return days === 1 ? '1 day ago' : `${days} days ago`;
    return formatDate(isoString);
  } catch {
    return isoString;
  }
}

/**
 * Build URLSearchParams from a filter state object for /v1/staff/signups.
 * Omits undefined/null/empty values.
 */
export function deriveSignupFilters({status, marketing, earlyAccess, q, cursor, list} = {}) {
  const p = new URLSearchParams();
  if (list) p.set('list', list);
  if (status) p.set('status', status);
  if (marketing === true) p.set('marketing', 'true');
  if (earlyAccess === true) p.set('earlyAccess', 'true');
  if (q && q.trim()) p.set('q', q.trim().slice(0, 100));
  if (cursor) p.set('cursor', cursor);
  return p.toString();
}

/**
 * Escape HTML special characters in a string.
 * Used before inserting user content into innerHTML.
 */
export function escapeHtml(str) {
  if (typeof str !== 'string') return '';
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Convert Markdown text to sanitized HTML for newsletter preview.
 * Only supports a safe subset: headings, bold, italic, links, lists, paragraphs.
 * All text is HTML-escaped before inline markup is applied.
 */
export function markdownToHtml(text) {
  if (typeof text !== 'string' || !text.trim()) return '';

  // Split into blocks by blank lines
  const blocks = text.split(/\n{2,}/);
  const html = blocks.map(block => {
    block = block.trim();
    if (!block) return '';

    // Heading 3: ### heading
    if (block.startsWith('### ')) {
      return `<h3>${renderInline(block.slice(4))}</h3>`;
    }
    // Heading 2: ## heading
    if (block.startsWith('## ')) {
      return `<h2>${renderInline(block.slice(3))}</h2>`;
    }
    // Heading 1: # heading
    if (block.startsWith('# ')) {
      return `<h2>${renderInline(block.slice(2))}</h2>`;
    }

    // Unordered list: lines starting with - or *
    const lines = block.split('\n');
    if (lines.every(l => /^[-*] /.test(l.trim()))) {
      const items = lines.map(l => `<li>${renderInline(l.trim().replace(/^[-*] /, ''))}</li>`).join('');
      return `<ul>${items}</ul>`;
    }

    // Ordered list: lines starting with 1. 2. etc.
    if (lines.every(l => /^\d+\. /.test(l.trim()))) {
      const items = lines.map(l => `<li>${renderInline(l.trim().replace(/^\d+\. /, ''))}</li>`).join('');
      return `<ol>${items}</ol>`;
    }

    // Paragraph
    return `<p>${renderInline(block.replace(/\n/g, ' '))}</p>`;
  });

  return html.filter(Boolean).join('\n');
}

/**
 * Render inline Markdown (bold, italic, links) on an already-trusted string.
 * Escapes HTML first, then applies safe transformations.
 */
function renderInline(text) {
  // Escape HTML first to prevent injection
  let s = escapeHtml(text);

  // Links: [text](url) - only http/https URLs
  s = s.replace(/\[([^\]]*)\]\(([^)]*)\)/g, (_, linkText, url) => {
    const safe = /^https?:\/\//.test(url) ? url : '#';
    return `<a href="${escapeHtml(safe)}" rel="noopener">${linkText}</a>`;
  });

  // Bold: **text** or __text__
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/__([^_]+)__/g, '<strong>$1</strong>');

  // Italic: *text* or _text_
  s = s.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  s = s.replace(/_([^_]+)_/g, '<em>$1</em>');

  return s;
}

/**
 * Compute a trend value from a current and previous count.
 * Returns "up", "down", or "flat".
 */
export function computeTrend(current, previous) {
  if (typeof current !== 'number' || typeof previous !== 'number') return 'flat';
  if (current > previous) return 'up';
  if (current < previous) return 'down';
  return 'flat';
}

/**
 * Truncate a string to maxLen characters, appending '...' if truncated.
 */
export function truncate(str, maxLen) {
  if (typeof str !== 'string') return '';
  if (str.length <= maxLen) return str;
  return str.slice(0, maxLen) + '…';
}

/**
 * Format a date as YYYY-MM-DD for file names and display.
 */
export function formatDateShort(isoString) {
  if (!isoString) return '';
  try {
    return new Date(isoString).toISOString().slice(0, 10);
  } catch {
    return '';
  }
}
