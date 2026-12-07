import { describe, expect, it } from 'vitest';
import { artifactLink, parseArtifactLink } from './artifactLinks.js';

describe('artifactLink', () => {
  it('names the path in a Library open link', () => {
    expect(artifactLink('/Users/me/nekko-designs/pricing.html')).toBe('nekko-agent://library/open?path=%2FUsers%2Fme%2Fnekko-designs%2Fpricing.html');
  });

  it('round-trips Windows paths, spaces and non-ASCII names', () => {
    for (const path of ['C:\\Users\\me\\My Designs\\Café #1 & more.html', 'C:/Users/me/a b.png', '/home/me/ünï.svg', '\\\\nas\\share\\a.html']) {
      expect(parseArtifactLink(artifactLink(path))).toBe(path);
    }
  });
});

describe('parseArtifactLink', () => {
  it('turns away anything that is not a Library open link', () => {
    expect(parseArtifactLink('https://example.com/library/open?path=%2Fa.html')).toBeNull();
    expect(parseArtifactLink('nekko-agent://settings')).toBeNull();
    expect(parseArtifactLink('nekko-agent://library/other?path=%2Fa.html')).toBeNull();
    expect(parseArtifactLink('nekko-agent://hypergate/open?path=%2Fa.html')).toBeNull();
    expect(parseArtifactLink('not a url')).toBeNull();
  });

  it('needs an absolute path', () => {
    expect(parseArtifactLink('nekko-agent://library/open')).toBeNull();
    expect(parseArtifactLink('nekko-agent://library/open?path=')).toBeNull();
    expect(parseArtifactLink('nekko-agent://library/open?path=a.html')).toBeNull();
    expect(parseArtifactLink('nekko-agent://library/open?path=..%2Fa.html')).toBeNull();
    expect(parseArtifactLink('nekko-agent://library/open?path=%2F%2Fevil%2Fa.html')).toBeNull();
  });

  it('refuses a path that climbs out or carries a NUL', () => {
    expect(parseArtifactLink('nekko-agent://library/open?path=%2Fa%2F..%2F..%2Fetc%2Fpasswd')).toBeNull();
    expect(parseArtifactLink('nekko-agent://library/open?path=C%3A%5Ca%5C..%5Cb.html')).toBeNull();
    expect(parseArtifactLink('nekko-agent://library/open?path=%2Fa%00.html')).toBeNull();
  });

  it('refuses an absurdly long path', () => {
    expect(parseArtifactLink(`nekko-agent://library/open?path=${encodeURIComponent('/' + 'a'.repeat(5000))}`)).toBeNull();
  });
});
