const net = require('net');
const dns = require('dns').promises;

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
]);

function isPrivateIpv4(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isPrivateIpv6(ip) {
  const norm = ip.toLowerCase().split('%')[0];
  if (norm === '::' || norm === '::1') return true;
  if (norm.startsWith('fc') || norm.startsWith('fd')) return true; // ULA fc00::/7
  if (/^fe[89ab]/.test(norm)) return true; // link-local fe80::/10
  if (norm.startsWith('::ffff:')) {
    const v4 = norm.slice('::ffff:'.length);
    if (net.isIPv4(v4)) return isPrivateIpv4(v4);
    return true;
  }
  return false;
}

function isPrivateIp(ip) {
  const kind = net.isIP(ip);
  if (kind === 4) return isPrivateIpv4(ip);
  if (kind === 6) return isPrivateIpv6(ip);
  return true;
}

/**
 * 커스텀 AI 엔드포인트 URL이 안전한 외부 http(s) 주소인지 동기 검증한다.
 * 루프백·사설망·링크-로컬·메타데이터 호스트는 SSRF 방지를 위해 차단한다.
 */
function validateCustomBaseUrl(raw) {
  let u;
  try {
    u = new URL(String(raw || '').trim());
  } catch {
    throw new Error('올바른 엔드포인트 URL 형식이 아닙니다.');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error('엔드포인트 주소는 http:// 또는 https:// 로 시작해야 합니다.');
  }
  if (u.username || u.password) {
    throw new Error('엔드포인트 URL에 인증 정보를 포함할 수 없습니다.');
  }
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (
    !host ||
    BLOCKED_HOSTNAMES.has(host) ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    throw new Error('내부 네트워크 또는 로컬 호스트 주소는 사용할 수 없습니다.');
  }
  if (net.isIP(host) && isPrivateIp(host)) {
    throw new Error('사설 IP 또는 루프백 주소는 사용할 수 없습니다.');
  }
  return u.toString().replace(/\/+$/, '');
}

/**
 * 실제 fetch 직전 DNS 해석 결과까지 확인해 사설 IP 리바인딩을 차단한다.
 */
async function assertSafeExternalUrl(raw) {
  const cleaned = validateCustomBaseUrl(raw);
  const host = new URL(cleaned).hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) return cleaned;
  let records;
  try {
    records = await dns.lookup(host, { all: true });
  } catch {
    return cleaned; // 네트워크/DNS 오류는 fetch 에러로 위임
  }
  if (records.some((r) => isPrivateIp(r.address))) {
    throw new Error('사설 IP 또는 루프백 주소로 해석되는 호스트는 사용할 수 없습니다.');
  }
  return cleaned;
}

module.exports = {
  isPrivateIp,
  validateCustomBaseUrl,
  assertSafeExternalUrl,
};
