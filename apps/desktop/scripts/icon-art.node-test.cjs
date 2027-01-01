const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { PNG } = require('pngjs');
const { iconSvg, bannerSvg, bareMarkSvg, logoSvg, HEAD, INK, ICON_INK, TILE, TILE_END } = require('./icon-art.cjs');

const root = join(__dirname, '../../..');
const text = (file) => readFileSync(join(root, file), 'utf8');
const legacy = /#(?:101714|263d2d|f2f1e9|a7c8ac|9d8ce6|6d5efc)\b/i;
const hash = (value) => createHash('sha256').update(value).digest('hex');

for (const size of [16, 24, 32, 48, 64, 128, 256, 512, 1024]) {
  test(`app icon uses white on the plum tile at ${size}px, preserving the cat geometry`, () => {
    const svg = iconSvg(size);
    assert.equal(ICON_INK, '#FFFFFF');
    assert.equal(TILE, '#190019');
    assert.equal(TILE_END, '#3A1438');
    assert.ok(svg.includes(`d="${HEAD}"`));
    assert.ok(svg.includes(`fill="${ICON_INK}"`));
    assert.ok(svg.includes(`stop-color="${TILE}"`));
    assert.ok(svg.includes(`stop-color="${TILE_END}"`));
    assert.doesNotMatch(svg, legacy);
    assert.equal(iconSvg(size, size, INK), svg.replaceAll(ICON_INK, INK));
    if (size < 64) assert.ok(svg.includes(`stroke="${ICON_INK}"`));
  });
}

test('the icon and live in-app mark retain identical outline geometry', () => {
  assert.ok(text('apps/desktop/src/renderer/components/BrandMark.tsx').includes(`'${HEAD}'`));
});

const banners = [
  { name: 'header', w: 150, h: 57, opts: { markSize: 40, markX: 10, markY: 8, title: 'Nekko Agent', titleSize: 12, layout: 'row' } },
  { name: 'sidebar', w: 164, h: 314, opts: { markSize: 88, markX: 38, markY: 62, title: 'Nekko Agent', titleSize: 22, layout: 'column' } },
];
for (const { name, w, h, opts } of banners) {
  test(`installer ${name} uses legible light plum on plum, including its committed bitmap`, () => {
    assert.equal(INK, '#C99BB3');
    for (const svg of [bannerSvg(w, h, opts), bannerSvg(w, h, opts, w * 2, h * 2)]) {
      assert.doesNotMatch(svg, legacy);
      assert.ok(svg.includes(`fill="${INK}"`));
      assert.match(svg, /Nekko Agent/);
    }
    const file = name === 'header' ? 'installerHeader.bmp' : 'installerSidebar.bmp';
    const bmp = readFileSync(join(__dirname, '../build', file));
    assert.equal(bmp.toString('ascii', 0, 2), 'BM');
    assert.equal(bmp.readInt32LE(18), w);
    assert.equal(bmp.readInt32LE(22), h);
    assert.equal(bmp.readUInt16LE(28), 24);
    const offset = bmp.readUInt32LE(10), stride = Math.ceil(w * 3 / 4) * 4;
    let lightPlum = 0;
    for (let y = opts.markY; y < opts.markY + opts.markSize; y++) {
      for (let x = opts.markX; x < opts.markX + opts.markSize; x++) {
        const at = offset + (h - 1 - y) * stride + x * 3;
        if ([bmp[at + 2], bmp[at + 1], bmp[at]].every((v, i) => Math.abs(v - [201, 155, 179][i]) <= 4)) lightPlum++;
      }
    }
    assert.ok(lightPlum > 0, 'cat crop contains lightPlum ink');
  });
}

test('committed web, desktop and iOS vectors match their generators', () => {
  assert.equal(iconSvg(512), text('apps/desktop/build/icon.svg'));
  assert.equal(iconSvg(512, 64), text('apps/desktop/src/renderer/public/icon.svg'));
  assert.equal(iconSvg(32).replace(/ width="\d+" height="\d+"/, ''), text('apps/website/favicon.svg'));
  assert.equal(logoSvg(), text('apps/website/logo.svg'));
  for (const [file, color, background] of [['icon.svg', ICON_INK, 'gradient'], ['icon-dark.svg', INK, TILE]]) {
    assert.equal(bareMarkSvg(1024, { color, background, inset: 0.687 }), text(`apps/ios/App/Assets.xcassets/AppIcon.appiconset/${file}`));
  }
});

function checkPng(bytes, size) {
  const png = PNG.sync.read(bytes);
  assert.equal(png.width, size);
  assert.equal(png.height, size);
  let plum = 0, mark = 0;
  for (let i = 0; i < png.data.length; i += 4) {
    const [r, g, b, a] = png.data.subarray(i, i + 4);
    if (a === 0) continue;
    assert.ok(!(g > r + 3 && r < 80), `no retired green ground: ${r},${g},${b}`);
    if (r > g + 8 && b > g + 8 && r < 100) plum++;
    if (r > 180 && g > 140 && b > 160) mark++;
  }
  assert.ok(plum > 0, 'deep plum ground');
  assert.ok(mark > 0, 'white or light plum mark');
  return png;
}

for (const [file, size] of [
  ['apps/desktop/build/icon.png', 512],
  ['apps/desktop/src/renderer/public/icon-512.png', 512],
  ['apps/ios/App/Assets.xcassets/AppIcon.appiconset/AppIcon-1024.png', 1024],
  ['apps/ios/App/Assets.xcassets/AppIcon.appiconset/AppIcon-Dark-1024.png', 1024],
  ['apps/ios/Watch/Assets.xcassets/AppIcon.appiconset/AppIcon-1024.png', 1024],
]) {
  test(`${file} contains current plum/white artwork, not stale green pixels`, () => {
    const bytes = readFileSync(join(root, file));
    const png = checkPng(bytes, size);
    if (file.includes('/ios/')) {
      assert.equal(bytes[25], 2, 'native icon is opaque RGB');
      for (let i = 3; i < png.data.length; i += 4) assert.equal(png.data[i], 255);
    }
  });
}

test('macOS bundle tile occupies the centered 824px grid without a second backing', () => {
  const { data, width } = checkPng(readFileSync(join(__dirname, '../build/icon-mac.png')), 1024);
  const opaque = (x, y) => data[(y * width + x) * 4 + 3] >= 128;
  for (let i = 0; i < width; i++) {
    const inside = i >= 100 && i < 924;
    assert.equal(opaque(i, 512), inside, 'horizontal tile bounds');
    assert.equal(opaque(512, i), inside, 'vertical tile bounds');
  }
});

test('desktop/PWA and iOS/Watch raster copies stay synchronized', () => {
  const same = (a, b) => assert.equal(hash(readFileSync(join(root, a))), hash(readFileSync(join(root, b))));
  same('apps/desktop/build/icon.png', 'apps/desktop/src/renderer/public/icon-512.png');
  same('apps/ios/App/Assets.xcassets/AppIcon.appiconset/AppIcon-1024.png', 'apps/ios/Watch/Assets.xcassets/AppIcon.appiconset/AppIcon-1024.png');
});

test('Windows ICO contains correct PNG dimensions and current art for every requested size', () => {
  const ico = readFileSync(join(__dirname, '../build/icon.ico'));
  assert.equal(ico.readUInt16LE(2), 1);
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  assert.equal(ico.readUInt16LE(4), sizes.length);
  sizes.forEach((size, i) => {
    const at = 6 + i * 16;
    assert.equal(ico[at] || 256, size);
    assert.equal(ico[at + 1] || 256, size);
    const offset = ico.readUInt32LE(at + 12), length = ico.readUInt32LE(at + 8);
    checkPng(ico.subarray(offset, offset + length), size);
  });
});

test('Android launcher uses the current opaque ARGB palette without recoloring widget surfaces', () => {
  const colors = text('apps/android/app/src/main/res/values/colors.xml');
  assert.match(colors, /name="ic_launcher_background">#FF190019</);
  assert.match(colors, /name="ic_launcher_mark">#FFFFFFFF</);
  assert.match(colors, /name="widget_surface">#FFFFFFFF</);
  const tile = text('apps/android/app/src/main/res/drawable/ic_launcher_background.xml');
  assert.ok(tile.includes(`android:startColor="${TILE}"`));
  assert.ok(tile.includes(`android:endColor="${TILE_END}"`));
  assert.doesNotMatch(tile, legacy);
});

test('every live favicon, logo and social-card reference is cache-busted consistently', () => {
  for (const file of ['apps/website/index.html', 'apps/website/privacy.html', 'scripts/build-docs.mjs']) {
    const source = text(file);
    const refs = [...source.matchAll(/(?:favicon\.svg|logo\.svg)\?v=([^"\s]+)/g)];
    assert.ok(refs.length >= 2);
    for (const ref of refs) assert.equal(ref[1], 'plum-white-2');
  }
  // Social cards are regenerated independently from the unchanged site icons.
  for (const file of ['apps/website/index.html', 'scripts/build-docs.mjs']) {
    const refs = [...text(file).matchAll(/og\.png\?v=([^"`\s]+)/g)];
    assert.ok(refs.length >= 1, `${file} references the site card`);
    for (const ref of refs) assert.equal(ref[1], 'plum-3');
  }
  const docsBuilder = text('scripts/build-docs.mjs');
  const cardVersion = /const OG_VERSION = '([^']+)'/.exec(docsBuilder)?.[1];
  assert.equal(cardVersion, '2');
  assert.match(docsBuilder, /\/og\/docs-.*\.jpg\?v=\$\{OG_VERSION\}/);
  for (const page of ['beta', 'status', 'privacy']) {
    const refs = [...text(`apps/website/${page}.html`).matchAll(/https:\/\/nekkoagent\.com\/og\/([^?]+)\.jpg\?v=([^"\s]+)/g)];
    assert.equal(refs.length, 2, `${page} has Open Graph and Twitter cards`);
    for (const ref of refs) {
      assert.equal(ref[1], page);
      assert.equal(ref[2], cardVersion);
    }
  }
  const html = text('apps/desktop/src/renderer/index.html');
  assert.match(html, /rel="icon" type="image\/svg\+xml" href="\.\/icon.svg\?v=plum-white-2"/);
  assert.match(html, /rel="apple-touch-icon" href="\.\/icon-512.png\?v=plum-white-2"/);
  const manifest = JSON.parse(text('apps/desktop/src/renderer/public/manifest.webmanifest'));
  assert.equal(manifest.background_color, TILE);
  assert.equal(manifest.theme_color, TILE);
  assert.equal(manifest.icons[0].src, 'icon-512.png?v=plum-white-2');
});

test('the old Agent Nekko social card is replaced by the current brand banner', () => {
  const png = PNG.sync.read(readFileSync(join(root, 'apps/website/og.png')));
  assert.equal(png.width, 1200);
  assert.equal(png.height, 630);
  assert.ok(text('scripts/make-site-icon.cjs').includes('docs/brand/nekko-banner-1280x640.png'));
});
