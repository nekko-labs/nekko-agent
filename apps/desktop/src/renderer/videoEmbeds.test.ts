import { describe, expect, it } from 'vitest';
import { videoEmbed } from './videoEmbeds.js';

const yt = (id: string, more = '') => `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&playsinline=1&rel=0${more}`;
describe('videoEmbed', () => {
  it.each([
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', yt('dQw4w9WgXcQ')],
    ['https://youtu.be/dQw4w9WgXcQ?si=tracking&t=1m30s', yt('dQw4w9WgXcQ', '&start=90')],
    ['https://m.youtube.com/watch?list=PL1&v=dQw4w9WgXcQ&t=42', yt('dQw4w9WgXcQ', '&start=42')],
    ['https://www.youtube.com/live/dQw4w9WgXcQ', yt('dQw4w9WgXcQ')],
    ['https://www.tiktok.com/@scout2015/video/6718335390845095173?lang=en', 'https://www.tiktok.com/player/v1/6718335390845095173?autoplay=1&rel=0'],
    ['https://www.instagram.com/reel/C8abcDEF_12/?igsh=x', 'https://www.instagram.com/reel/C8abcDEF_12/embed/'],
    ['https://www.instagram.com/someone/p/C8abcDEF_12/', 'https://www.instagram.com/p/C8abcDEF_12/embed/'],
  ])('plays %s', (href, src) => { expect(videoEmbed(href)?.src).toBe(src); });
  it('knows which are tall', () => {
    expect(videoEmbed('https://youtube.com/shorts/dQw4w9WgXcQ')?.tall).toBe(true);
    expect(videoEmbed('https://youtu.be/dQw4w9WgXcQ')?.tall).toBe(false);
  });
  it.each([
    'https://www.youtube.com/', 'https://www.youtube.com/@channel', 'https://www.youtube.com/watch?v=short', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ"><',
    'https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ', 'https://user:pw@youtube.com/watch?v=dQw4w9WgXcQ', 'https://vm.tiktok.com/ZM8abc/', 'https://www.tiktok.com/@scout2015',
    'https://www.instagram.com/someone/', 'https://www.instagram.com/stories/someone/123456/', 'javascript:alert(1)', 'not a link',
  ])('leaves %s as a link', (href) => { expect(videoEmbed(href)).toBeNull(); });
});
