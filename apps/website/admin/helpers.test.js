import test from 'node:test';
import assert from 'node:assert/strict';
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
  // A known base64url-encoded string
  const key = 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U';
  const arr = base64urlToUint8Array(key);
  assert.ok(arr instanceof Uint8Array);
  assert.equal(arr.length, 65); // uncompressed EC key
});

test('base64urlToUint8Array handles padding-free input', () => {
  // Simple base64url string without padding
  const key = 'SGVsbG8'; // 'Hello' in base64url
  const arr = base64urlToUint8Array(key);
  assert.ok(arr instanceof Uint8Array);
  assert.equal(arr.length, 5);
  assert.equal(String.fromCharCode(...arr), 'Hello');
});

test('base64urlToUint8Array throws on non-string', () => {
  assert.throws(() => base64urlToUint8Array(null), TypeError);
  assert.throws(() => base64urlToUint8Array(42), TypeError);
});

// formatDate
test('formatDate formats ISO string to readable date', () => {
  const result = formatDate('2027-01-07T00:00:00Z');
  assert.ok(result.includes('2027'));
  assert.ok(result.includes('7'));
});

test('formatDate returns empty string for falsy input', () => {
  assert.equal(formatDate(''), '');
  assert.equal(formatDate(null), '');
  assert.equal(formatDate(undefined), '');
});

// formatRelative
test('formatRelative returns "just now" for very recent dates', () => {
  const result = formatRelative(new Date().toISOString());
  assert.equal(result, 'just now');
});

test('formatRelative returns hours for recent dates', () => {
  const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  assert.equal(formatRelative(twoHoursAgo), '2 hours ago');
});

test('formatRelative returns formatted date for old dates', () => {
  const result = formatRelative('2020-01-01T00:00:00Z');
  // Should fall back to formatDate for dates > 30 days ago
  assert.ok(result.includes('2020'));
});

test('formatRelative returns empty string for falsy', () => {
  assert.equal(formatRelative(''), '');
  assert.equal(formatRelative(null), '');
});

// deriveSignupFilters
test('deriveSignupFilters builds query string from filters', () => {
  const q = deriveSignupFilters({ status: 'confirmed', q: 'test@', list: 'beta' });
  assert.ok(q.includes('status=confirmed'));
  assert.ok(q.includes('q=test%40'));
  assert.ok(q.includes('list=beta'));
});

test('deriveSignupFilters omits false/undefined values', () => {
  const q = deriveSignupFilters({ status: '', marketing: false });
  assert.equal(q, '');
});

test('deriveSignupFilters includes marketing=true when set', () => {
  const q = deriveSignupFilters({ marketing: true });
  assert.ok(q.includes('marketing=true'));
});

test('deriveSignupFilters truncates q to 100 characters', () => {
  const longQ = 'a'.repeat(200);
  const q = deriveSignupFilters({ q: longQ });
  const params = new URLSearchParams(q);
  assert.equal(params.get('q').length, 100);
});

// escapeHtml
test('escapeHtml escapes all dangerous characters', () => {
  assert.equal(escapeHtml('<script>alert(1)</script>'), '&lt;script&gt;alert(1)&lt;/script&gt;');
  assert.equal(escapeHtml('"hello"'), '&quot;hello&quot;');
  assert.equal(escapeHtml("it's"), 'it&#39;s');
  assert.equal(escapeHtml('a & b'), 'a &amp; b');
});

test('escapeHtml returns empty string for non-string', () => {
  assert.equal(escapeHtml(null), '');
  assert.equal(escapeHtml(undefined), '');
  assert.equal(escapeHtml(42), '');
});

// markdownToHtml
test('markdownToHtml converts headings', () => {
  assert.ok(markdownToHtml('## Hello').includes('<h2>Hello</h2>'));
  assert.ok(markdownToHtml('### World').includes('<h3>World</h3>'));
  assert.ok(markdownToHtml('# Top').includes('<h2>Top</h2>')); // H1 -> H2
});

test('markdownToHtml wraps paragraphs in p tags', () => {
  const result = markdownToHtml('Hello world');
  assert.ok(result.includes('<p>Hello world</p>'));
});

test('markdownToHtml escapes HTML in text', () => {
  const result = markdownToHtml('<script>evil</script>');
  assert.ok(result.includes('&lt;script&gt;'));
  assert.ok(!result.includes('<script>'));
});

test('markdownToHtml renders bold and italic', () => {
  assert.ok(markdownToHtml('**bold**').includes('<strong>bold</strong>'));
  assert.ok(markdownToHtml('*italic*').includes('<em>italic</em>'));
});

test('markdownToHtml renders unordered lists', () => {
  const result = markdownToHtml('- item one\n- item two');
  assert.ok(result.includes('<ul>'));
  assert.ok(result.includes('<li>item one</li>'));
  assert.ok(result.includes('<li>item two</li>'));
});

test('markdownToHtml renders links with https only', () => {
  const result = markdownToHtml('[Nekko](https://nekkoagent.com)');
  assert.ok(result.includes('href="https://nekkoagent.com"'));
});

test('markdownToHtml blocks javascript: URLs in links', () => {
  const result = markdownToHtml('[evil](javascript:alert(1))');
  assert.ok(!result.includes('javascript:'));
  assert.ok(result.includes('href="#"'));
});

test('markdownToHtml returns empty string for empty input', () => {
  assert.equal(markdownToHtml(''), '');
  assert.equal(markdownToHtml('   '), '');
});

// computeTrend
test('computeTrend returns "up" when current > previous', () => {
  assert.equal(computeTrend(10, 5), 'up');
});

test('computeTrend returns "down" when current < previous', () => {
  assert.equal(computeTrend(5, 10), 'down');
});

test('computeTrend returns "flat" when equal', () => {
  assert.equal(computeTrend(7, 7), 'flat');
});

test('computeTrend returns "flat" for non-numbers', () => {
  assert.equal(computeTrend(null, null), 'flat');
  assert.equal(computeTrend('a', 'b'), 'flat');
});

// truncate
test('truncate returns string unchanged when short enough', () => {
  assert.equal(truncate('hello', 10), 'hello');
});

test('truncate appends ellipsis when over limit', () => {
  const result = truncate('hello world', 5);
  assert.ok(result.startsWith('hello'));
  assert.ok(result.endsWith('…'));
  assert.equal(result.length, 6);
});

test('truncate returns empty string for non-string', () => {
  assert.equal(truncate(null, 10), '');
});

// formatDateShort
test('formatDateShort returns YYYY-MM-DD format', () => {
  assert.equal(formatDateShort('2026-12-07T10:00:00Z'), '2026-12-07');
});

test('formatDateShort returns empty for falsy', () => {
  assert.equal(formatDateShort(''), '');
  assert.equal(formatDateShort(null), '');
});
