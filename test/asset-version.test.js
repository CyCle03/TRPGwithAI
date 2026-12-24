const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const HTML_FILES = ['index.html', 'play.html', 'chat.html'];
const IGNORED_ASSETS = new Set(['/socket.io/socket.io.js']);

function walkAssets(dir, base, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkAssets(full, base, out);
    else if (/\.(css|js|mjs)$/i.test(ent.name)) out.push(path.relative(base, full).replace(/\\/g, '/'));
  }
  return out;
}

function computeContentHash() {
  const files = walkAssets(PUBLIC_DIR, PUBLIC_DIR).sort();
  const h = crypto.createHash('sha256');
  for (const f of files) {
    h.update(f + '\0');
    h.update(fs.readFileSync(path.join(PUBLIC_DIR, f)));
  }
  return h.digest('hex').slice(0, 8);
}

function extractLocalAssets(html) {
  const assets = [];
  const patterns = [
    /<link\b[^>]*rel=["']stylesheet["'][^>]*href=["'](\/[^"']+)["']/gi,
    /<script\b[^>]*src=["'](\/[^"']+)["']/gi,
  ];
  for (const re of patterns) {
    let match;
    while ((match = re.exec(html)) !== null) assets.push(match[1]);
  }
  return assets;
}

test('all HTML local CSS/JS assets exist and match current content-hash ?v=', () => {
  const expectedHash = computeContentHash();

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
      assert.equal(
        v,
        expectedHash,
        `${htmlFile}: ${url.pathname} ?v=${v} is stale; expected content hash ${expectedHash}`
      );
    }
  }
});
