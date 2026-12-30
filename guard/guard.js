// Fotobuch reverse-proxy guard: secret path, login-failure IP bans, anti-crawler headers.
// Authentication is handled by the app's in-page login form; the guard never asks for HTTP Basic Auth.
// Runs locally behind a TLS terminator (for example Tailscale Funnel) and proxies to the app on loopback only.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const HOST = process.env.GUARD_HOST || '127.0.0.1';
const PORT = Number(process.env.GUARD_PORT || 9443);
const APP_HOST = process.env.APP_HOST || '127.0.0.1';
const APP_PORT = Number(process.env.APP_PORT || 8790);
const SECRET = String(process.env.SECRET_PATH || '').replace(/^\/+|\/+$/g, '');
const MCP_TOKEN = String(process.env.MCP_TOKEN || '');
const FAIL_LIMIT = Math.max(1, Number(process.env.GUARD_FAIL_LIMIT || 3));
const BAN_HOURS = Math.max(0.1, Number(process.env.GUARD_BAN_HOURS || 6));
const BAN_MS = BAN_HOURS * 3600 * 1000;
const BANS_FILE = process.env.GUARD_BANS_FILE || '/data/guard/bans.json';

if (!SECRET || SECRET.length < 24) { console.error('[guard] SECRET_PATH missing or shorter than 24 characters'); process.exit(1); }

const bans = new Map();      // ip -> until ms
const failures = new Map();  // ip -> { count, first }
const secretBuf = Buffer.from('/' + SECRET);
function safeEqual(a, b) {
  const ab = Buffer.from(String(a)); const bb = Buffer.from(String(b));
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}
function safeEqualBuf(ab, bb) { return ab.length === bb.length && crypto.timingSafeEqual(ab, bb); }

function loadBans() {
  try {
    const raw = JSON.parse(fs.readFileSync(BANS_FILE, 'utf8'));
    const now = Date.now();
    for (const [ip, until] of Object.entries(raw || {})) if (Number(until) > now) bans.set(ip, Number(until));
  } catch { /* first start */ }
}
function saveBans() {
  try {
    fs.mkdirSync(path.dirname(BANS_FILE), { recursive: true });
    const obj = {}; for (const [ip, until] of bans) if (until > Date.now()) obj[ip] = until;
    const tmp = BANS_FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(obj), { mode: 0o600 }); fs.renameSync(tmp, BANS_FILE);
  } catch { /* non-fatal */ }
}
loadBans();

function isLocal(addr) { return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1'; }
function clientIp(req) {
  if (isLocal(req.socket.remoteAddress || '')) {
    const xff = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).find(Boolean);
    if (xff) return xff.replace(/^::ffff:/, '');
  }
  return String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
}
function isBanned(ip) {
  const until = bans.get(ip); if (!until) return false;
  if (until <= Date.now()) { bans.delete(ip); failures.delete(ip); saveBans(); return false; }
  return true;
}
function registerFailure(ip) {
  const rec = failures.get(ip) || { count: 0, first: Date.now() };
  rec.count++; failures.set(ip, rec);
  if (rec.count > FAIL_LIMIT) {
    bans.set(ip, Date.now() + BAN_MS); failures.delete(ip); saveBans();
    console.log(`[guard] banned ${ip} for ${BAN_HOURS}h after ${rec.count} failed attempts`);
    return true;
  }
  return false;
}
function clearFailures(ip) { if (failures.delete(ip)) { /* noop */ } }

const SECURITY_HEADERS = {
  'Strict-Transport-Security': 'max-age=31536000',
  'X-Robots-Tag': 'noindex, nofollow, noarchive, nosnippet, noimageindex',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'geolocation=(), microphone=(), camera=(), payment=()',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; worker-src 'self' blob:; connect-src 'self'; font-src 'self' data:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
};
function setSecurityHeaders(res) { for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v); }

function empty404(res, ip) {
  // Never reveal hints, headers or the secret path.
  res.writeHead(404, { 'Content-Length': '0', 'Cache-Control': 'no-store', 'X-Robots-Tag': SECURITY_HEADERS['X-Robots-Tag'], 'Referrer-Policy': 'no-referrer' });
  res.end();
}
function robots(res) {
  const body = 'User-agent: *\nDisallow: /\n';
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Length': Buffer.byteLength(body), 'Cache-Control': 'no-store', ...SECURITY_HEADERS });
  res.end(body);
}
function proxy(req, res, upstreamPath, extraHeaders = {}, hooks = {}) {
  const headers = { ...req.headers };
  delete headers.host; delete headers.authorization;
  for (const k of Object.keys(headers)) if (k.startsWith('x-fotobuch-')) delete headers[k];
  headers.host = `${APP_HOST}:${APP_PORT}`;
  headers['x-forwarded-prefix'] = '/' + SECRET;
  Object.assign(headers, extraHeaders);
  const preq = http.request({ host: APP_HOST, port: APP_PORT, method: req.method, path: upstreamPath, headers }, (pres) => {
    if (hooks.onStatus) { try { hooks.onStatus(pres.statusCode || 502); } catch {} }
    const out = { ...pres.headers };
    delete out.server; delete out['x-powered-by'];
    setSecurityHeaders(res);
    for (const [k, v] of Object.entries(out)) if (k.toLowerCase() !== 'server' && k.toLowerCase() !== 'x-powered-by') res.setHeader(k, v);
    res.statusCode = pres.statusCode || 502;
    pres.pipe(res);
  });
  preq.on('error', () => { if (!res.headersSent) empty404(res); else res.destroy(); });
  req.on('aborted', () => preq.destroy());
  req.pipe(preq);
}

const server = http.createServer((req, res) => {
  const ip = clientIp(req);
  if (isBanned(ip)) return empty404(res, ip);
  const rawUrl = req.url || '/';
  const qIndex = rawUrl.indexOf('?'); const pathname = qIndex >= 0 ? rawUrl.slice(0, qIndex) : rawUrl; const query = qIndex >= 0 ? rawUrl.slice(qIndex) : '';
  if (pathname === '/robots.txt') return robots(res);
  // Browser icon requests must stay invisible and must never count toward an IP ban.
  if (pathname === '/favicon.ico' || pathname === '/apple-touch-icon.png' || pathname === '/apple-touch-icon-precomposed.png') return empty404(res, ip);

  // Secret prefix: /<secret> or /<secret>/...
  const pbuf = Buffer.from(pathname);
  const prefixLen = Math.min(pbuf.length, secretBuf.length);
  const prefixMatches = prefixLen === secretBuf.length && safeEqualBuf(secretBuf, pbuf.subarray(0, prefixLen));
  const nextChar = pathname[secretBuf.length];
  if (!prefixMatches || (nextChar !== undefined && nextChar !== '/')) {
    const banned = registerFailure(ip);
    return empty404(res, banned);
  }
  let upstreamPath = pathname.slice(secretBuf.length) || '/';
  if (!upstreamPath.startsWith('/')) upstreamPath = '/' + upstreamPath;
  upstreamPath += query;

  // MCP endpoint: bearer token (Perplexity / agents); normal app traffic uses the in-page login.
  const isMcp = upstreamPath === '/mcp' || upstreamPath.startsWith('/mcp?');
  if (isMcp) {
    const auth = String(req.headers.authorization || '');
    if (!MCP_TOKEN || !safeEqual(auth, `Bearer ${MCP_TOKEN}`)) {
      const banned = registerFailure(ip);
      if (banned) return empty404(res, ip);
      res.writeHead(401, { 'Content-Length': '0', 'Cache-Control': 'no-store', ...SECURITY_HEADERS });
      return res.end();
    }
    clearFailures(ip);
    req.url = upstreamPath;
    return proxy(req, res, upstreamPath, { authorization: req.headers.authorization });
  }

  // No HTTP Basic Auth prompt: the app shows its own password-manager-friendly login form.
  // Failed page logins are still counted here (upstream 401 on POST /api/auth/login) and banned.
  req.url = upstreamPath;
  const routePath = upstreamPath.split('?')[0];
  const isLogin = req.method === 'POST' && routePath === '/api/auth/login';
  proxy(req, res, upstreamPath, {}, isLogin ? {
    onStatus(code) {
      if (code === 401) {
        const banned = registerFailure(ip);
        if (banned) console.log(`[guard] banned ${ip} for ${BAN_HOURS}h after too many login failures`);
      } else if (code >= 200 && code < 300) {
        clearFailures(ip);
      }
    },
  } : {});
});
server.keepAliveTimeout = 65000;
server.headersTimeout = 70000;
server.listen(PORT, HOST, () => console.log(`[guard] listening on http://${HOST}:${PORT}`));
process.on('SIGTERM', () => server.close(() => process.exit(0)));
process.on('SIGINT', () => server.close(() => process.exit(0)));
