const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const HTML_FILES = ['index.html', 'play.html', 'chat.html'];
const IGNORED_ASSETS = new Set(['/socket.io/socket.io.js']);

function extractLocalAssets(html) {
  const assets = [];
  const patterns = [
    /<link\b[^>]*rel=["']stylesheet["'][^>]*href=["'](\/[^"']+)["']/gi,
    /<script\b[^>]*src=["'](\/[^"']+)["']/gi,
  ];
  for (const re of patterns) {
    let match;
    while ((match = re.exec(html)) !== null) {
      assets.push(match[1]);
    }
  }
  return assets;
}

test('all HTML local CSS/JS assets exist and share one ?v= release version', () => {
  const versions = new Set();

  for (const htmlFile of HTML_FILES) {
    const htmlPath = path.join(PUBLIC_DIR, htmlFile);
    const html = fs.readFileSync(htmlPath, 'utf8');
    const assets = extractLocalAssets(html);
    assert.ok(assets.length > 0, `${htmlFile} should reference local CSS/JS assets`);

    for (const rawRef of assets) {
      const url = new URL(rawRef, 'http://localhost');
      if (IGNORED_ASSETS.has(url.pathname)) continue;

      const diskPath = path.join(PUBLIC_DIR, url.pathname.replace(/^\/+/, ''));
      assert.ok(fs.existsSync(diskPath), `${htmlFile}: missing asset ${url.pathname}`);

      const v = url.searchParams.get('v');
      assert.ok(v && v.trim().length > 0, `${htmlFile}: ${url.pathname} is missing ?v= version`);
      versions.add(v);
    }
  }

  assert.equal(
    versions.size,
    1,
    `Expected a single shared ?v= asset version across HTML files, got: ${[...versions].join(', ')}`
  );
});
