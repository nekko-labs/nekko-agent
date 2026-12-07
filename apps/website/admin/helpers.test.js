import { test, expect } from 'vitest';
import {
  base64urlToUint8Array,
  formatDate,
  formatRelative,
  deriveSignupFilters,
  escapeHtml,
  markdownToHtml,
  computeTrend,
  truncate,
  formatDateShort,
} from './helpers.js';

// base64urlToUint8Array
test('base64urlToUint8Array converts a standard VAPID-style key', () => {
  const key = 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U';
  const arr = base64urlToUint8Array(key);
  expect(arr).toBeInstanceOf(Uint8Array);
  expect(arr.length).toBe(65); // uncompressed EC key
});

test('base64urlToUint8Array handles padding-free input', () => {
  const key = 'SGVsbG8'; // 'Hello' in base64url
  const arr = base64urlToUint8Array(key);
  expect(arr).toBeInstanceOf(Uint8Array);
  expect(arr.length).toBe(5);
  expect(String.fromCharCode(...arr)).toBe('Hello');
});

test('base64urlToUint8Array throws on non-string', () => {
  expect(() => base64urlToUint8Array(null)).toThrow(TypeError);
  expect(() => base64urlToUint8Array(42)).toThrow(TypeError);
});

// formatDate
test('formatDate formats ISO string to readable date', () => {
  const result = formatDate('2027-01-07T00:00:00Z');
  expect(result).toContain('2027');
  expect(result).toContain('7');
});

test('formatDate returns empty string for falsy input', () => {
  expect(formatDate('')).toBe('');
  expect(formatDate(null)).toBe('');
  expect(formatDate(undefined)).toBe('');
});

// formatRelative
test('formatRelative returns "just now" for very recent dates', () => {
  const result = formatRelative(new Date().toISOString());
  expect(result).toBe('just now');
});

test('formatRelative returns hours for recent dates', () => {
  const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  expect(formatRelative(twoHoursAgo)).toBe('2 hours ago');
});

test('formatRelative returns formatted date for old dates', () => {
  const result = formatRelative('2020-01-01T00:00:00Z');
  expect(result).toContain('2020');
});

test('formatRelative returns empty string for falsy', () => {
  expect(formatRelative('')).toBe('');
  expect(formatRelative(null)).toBe('');
});

// deriveSignupFilters
test('deriveSignupFilters builds query string from filters', () => {
  const q = deriveSignupFilters({ status: 'confirmed', q: 'test@', list: 'beta' });
  expect(q).toContain('status=confirmed');
  expect(q).toContain('q=test%40');
  expect(q).toContain('list=beta');
});

test('deriveSignupFilters omits false/undefined values', () => {
  const q = deriveSignupFilters({ status: '', marketing: false });
  expect(q).toBe('');
});

test('deriveSignupFilters includes marketing=true when set', () => {
  const q = deriveSignupFilters({ marketing: true });
  expect(q).toContain('marketing=true');
});

test('deriveSignupFilters truncates q to 100 characters', () => {
  const longQ = 'a'.repeat(200);
  const q = deriveSignupFilters({ q: longQ });
  const params = new URLSearchParams(q);
  expect(params.get('q').length).toBe(100);
});

// escapeHtml
test('escapeHtml escapes all dangerous characters', () => {
  expect(escapeHtml('<script>alert(1)</script>')).toBe('&lt;script&gt;alert(1)&lt;/script&gt;');
  expect(escapeHtml('"hello"')).toBe('&quot;hello&quot;');
  expect(escapeHtml("it's")).toBe('it&#39;s');
  expect(escapeHtml('a & b')).toBe('a &amp; b');
});

test('escapeHtml returns empty string for non-string', () => {
  expect(escapeHtml(null)).toBe('');
  expect(escapeHtml(undefined)).toBe('');
  expect(escapeHtml(42)).toBe('');
});

// markdownToHtml
test('markdownToHtml converts headings', () => {
  expect(markdownToHtml('## Hello')).toContain('<h2>Hello</h2>');
  expect(markdownToHtml('### World')).toContain('<h3>World</h3>');
  expect(markdownToHtml('# Top')).toContain('<h2>Top</h2>'); // H1 -> H2
});

test('markdownToHtml wraps paragraphs in p tags', () => {
  const result = markdownToHtml('Hello world');
  expect(result).toContain('<p>Hello world</p>');
});

test('markdownToHtml escapes HTML in text', () => {
  const result = markdownToHtml('<script>evil</script>');
  expect(result).toContain('&lt;script&gt;');
  expect(result).not.toContain('<script>');
});

test('markdownToHtml renders bold and italic', () => {
  expect(markdownToHtml('**bold**')).toContain('<strong>bold</strong>');
  expect(markdownToHtml('*italic*')).toContain('<em>italic</em>');
});

test('markdownToHtml renders unordered lists', () => {
  const result = markdownToHtml('- item one\n- item two');
  expect(result).toContain('<ul>');
  expect(result).toContain('<li>item one</li>');
  expect(result).toContain('<li>item two</li>');
});

test('markdownToHtml renders links with https only', () => {
  const result = markdownToHtml('[Nekko](https://nekkoagent.com)');
  expect(result).toContain('href="https://nekkoagent.com"');
});

test('markdownToHtml blocks javascript: URLs in links', () => {
  const result = markdownToHtml('[evil](javascript:alert(1))');
  expect(result).not.toContain('javascript:');
  expect(result).toContain('href="#"');
});

test('markdownToHtml returns empty string for empty input', () => {
  expect(markdownToHtml('')).toBe('');
  expect(markdownToHtml('   ')).toBe('');
});

// computeTrend
test('computeTrend returns "up" when current > previous', () => {
  expect(computeTrend(10, 5)).toBe('up');
});

test('computeTrend returns "down" when current < previous', () => {
  expect(computeTrend(5, 10)).toBe('down');
});

test('computeTrend returns "flat" when equal', () => {
  expect(computeTrend(7, 7)).toBe('flat');
});

test('computeTrend returns "flat" for non-numbers', () => {
  expect(computeTrend(null, null)).toBe('flat');
  expect(computeTrend('a', 'b')).toBe('flat');
});

// truncate
test('truncate returns string unchanged when short enough', () => {
  expect(truncate('hello', 10)).toBe('hello');
});

test('truncate appends ellipsis when over limit', () => {
  const result = truncate('hello world', 5);
  expect(result.startsWith('hello')).toBe(true);
  expect(result.endsWith('…')).toBe(true);
  expect(result.length).toBe(6);
});

test('truncate returns empty string for non-string', () => {
  expect(truncate(null, 10)).toBe('');
});

// formatDateShort
test('formatDateShort returns YYYY-MM-DD format', () => {
  expect(formatDateShort('2026-12-07T10:00:00Z')).toBe('2026-12-07');
});

test('formatDateShort returns empty for falsy', () => {
  expect(formatDateShort('')).toBe('');
  expect(formatDateShort(null)).toBe('');
});
