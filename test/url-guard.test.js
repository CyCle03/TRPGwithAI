const test = require('node:test');
const assert = require('node:assert/strict');
const { validateCustomBaseUrl } = require('../server/urlGuard');

test('validateCustomBaseUrl allows public https/http endpoints', () => {
  assert.equal(validateCustomBaseUrl('https://api.example.com/v1/'), 'https://api.example.com/v1');
  assert.equal(validateCustomBaseUrl('http://198.51.100.10:11434/v1'), 'http://198.51.100.10:11434/v1');
});

test('validateCustomBaseUrl blocks loopback, metadata, private IPs, and bad schemes', () => {
  const blocked = [
    'http://127.0.0.1:11434/v1',
    'http://localhost:3000',
    'http://169.254.169.254/latest/meta-data',
    'http://10.0.0.1:8080',
    'http://192.168.1.5:11434',
    'http://172.16.0.1:8000',
    'http://[::1]:11434',
    'http://[::ffff:127.0.0.1]:11434',
    'file:///etc/passwd',
    'https://user:pass@api.example.com/v1',
  ];
  for (const url of blocked) {
    assert.throws(() => validateCustomBaseUrl(url), `should block ${url}`);
  }
});
