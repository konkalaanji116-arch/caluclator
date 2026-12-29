'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { loadEnv, getBool, getInt, getList } = require('./env');

// Load .env before initializing the database module
loadEnv();

const db = require('./db');

const NODE_ENV = process.env.NODE_ENV || 'development';
const PORT = getInt('PORT', 3000);
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const SESSION_COOKIE = process.env.SESSION_COOKIE_NAME || 'leafcalc_session';
const SESSION_TTL_HOURS = Math.max(1, getInt('SESSION_TTL_HOURS', 24 * 7));
const COOKIE_SECURE = getBool('COOKIE_SECURE', NODE_ENV === 'production');
const MAX_BODY_BYTES = Math.max(1024, getInt('MAX_BODY_BYTES', 64 * 1024));
const ALLOW_ACCOUNT_RESET = getBool('ALLOW_ACCOUNT_RESET', NODE_ENV !== 'production');
const ALLOWED_ORIGINS = new Set(
  getList('ALLOWED_ORIGINS', [
    `http://localhost:${PORT}`,
    `http://127.0.0.1:${PORT}`,
  ])
);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const BLOCKED_FILES = new Set([
  'server.js',
  'db.js',
  'env.js',
  'package.json',
  'package-lock.json',
]);

// ---------------- Security & HTTP Helpers ----------------
function setSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Powered-By', '');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; style-src 'self' https://fonts.googleapis.com 'unsafe-inline'; " +
    "font-src 'self' https://fonts.gstatic.com; img-src 'self' data:; script-src 'self'; " +
    "connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
  );
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  setSecurityHeaders(res);
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(body);
}

function isSensitivePath(pathname) {
  let decoded = pathname;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return true;
  }
  const normalized = decoded.replaceAll('\\', '/').toLowerCase();
  // Block any dotfile (.env, .env.example, .gitignore, .git/...), traversal, DB, or source files
  if (normalized.includes('..') || /(^|\/)\./.test(normalized)) return true;
  if (normalized.startsWith('/data/') || normalized === '/data') return true;
  if (normalized.startsWith('/node_modules/')) return true;
  const base = path.posix.basename(normalized);
  if (BLOCKED_FILES.has(base) || base.endsWith('.db') || base.endsWith('.db-wal') || base.endsWith('.db-shm')) {
    return true;
  }
  return false;
}

function isAllowedOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // Non-browser clients (curl/tests) or same-origin requests without Origin header
  if (ALLOWED_ORIGINS.has(origin)) return true;
  // Also allow the current host (e.g. https://caluclator.onrender.com) so the site can call its own API
  try {
    const host = req.headers.host;
    if (host) {
      const proto = req.headers['x-forwarded-proto'] || (COOKIE_SECURE ? 'https' : 'http');
      const currentOrigin = `${proto}://${host}`;
      if (ALLOWED_ORIGINS.has(currentOrigin)) return true;
    }
  } catch {}
  return false;
}

function parseCookies(cookieHeader = '') {
  const cookies = {};
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const rawVal = part.slice(idx + 1).trim();
    try {
      cookies[key] = decodeURIComponent(rawVal);
    } catch {
      cookies[key] = rawVal;
    }
  }
  return cookies;
}

function getSessionToken(req) {
  const auth = req.headers.authorization;
  if (auth && auth.startsWith('Bearer ')) {
    return auth.slice(7).trim();
  }
  const cookies = parseCookies(req.headers.cookie);
  return cookies[SESSION_COOKIE] || null;
}

function makeSessionCookie(token) {
  // Session cookie (no Max-Age) so closing the browser prompts login again on the next visit
  const secureFlag = COOKIE_SECURE ? '; Secure' : '';
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/${secureFlag}`;
}

function clearSessionCookie() {
  const secureFlag = COOKIE_SECURE ? '; Secure' : '';
  return `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secureFlag}`;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        req.destroy();
        const err = new Error('Request body too large');
        err.statusCode = 413;
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          const err = new Error('Expected a JSON object');
          err.statusCode = 400;
          reject(err);
          return;
        }
        resolve(parsed);
      } catch {
        const err = new Error('Invalid JSON body');
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

async function requireAuth(req, res) {
  const token = getSessionToken(req);
  const user = await db.getSessionUser(token);
  if (!user) {
    sendJson(res, 401, { error: 'Please log in to continue.', code: 'UNAUTHORIZED' });
    return null;
  }
  return { user, token };
}

function serveStatic(req, res, pathname) {
  if (isSensitivePath(pathname)) {
    sendJson(res, 403, { error: 'Access denied.' });
    return;
  }

  const target = pathname === '/' ? '/index.html' : pathname;
  const resolved = path.resolve(PUBLIC_DIR, `.${target}`);

  if (!resolved.startsWith(PUBLIC_DIR + path.sep) && resolved !== path.join(PUBLIC_DIR, 'index.html')) {
    sendJson(res, 403, { error: 'Forbidden' });
    return;
  }

  fs.stat(resolved, (err, stats) => {
    if (err || !stats.isFile()) {
      if (!path.extname(target)) {
        const indexPath = path.join(PUBLIC_DIR, 'index.html');
        fs.readFile(indexPath, (readErr, data) => {
          if (readErr) {
            sendJson(res, 404, { error: 'Not found' });
            return;
          }
          setSecurityHeaders(res);
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(data);
        });
        return;
      }
      sendJson(res, 404, { error: 'Not found' });
      return;
    }

    const ext = path.extname(resolved).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    setSecurityHeaders(res);
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
    });
    fs.createReadStream(resolved).pipe(res);
  });
}

// ---------------- API Router ----------------
async function handleApi(req, res, pathname) {
  const method = req.method || 'GET';

  // CSRF Origin protection on state-changing API requests
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
    if (!isAllowedOrigin(req)) {
      sendJson(res, 403, { error: 'Origin not allowed.', code: 'FORBIDDEN_ORIGIN' });
      return;
    }
  }

  if (method === 'GET' && pathname === '/api/health') {
    const stats = await db.getStats();
    sendJson(res, 200, { ok: true, database: 'postgresql', ...stats });
    return;
  }

  if (method === 'GET' && pathname === '/api/profiles') {
    sendJson(res, 200, { profiles: await db.listProfiles() });
    return;
  }

  if (method === 'GET' && pathname === '/api/auth/me') {
    const auth = await requireAuth(req, res);
    if (!auth) return;
    sendJson(res, 200, { authenticated: true, user: auth.user });
    return;
  }

  if (method === 'POST' && pathname === '/api/auth/register') {
    const body = await readJsonBody(req);
    const name = String(body.name || '').trim();
    const password = String(body.password || '');

    if (!name || name.length > 40) {
      sendJson(res, 400, { error: 'Please enter a valid name (1–40 characters).', code: 'INVALID_NAME' });
      return;
    }
    if (password.length < 4 || password.length > 128) {
      sendJson(res, 400, { error: 'Password must be between 4 and 128 characters.', code: 'INVALID_PASSWORD_LENGTH' });
      return;
    }

    const existing = await db.findUserByName(name);
    if (existing) {
      sendJson(res, 409, {
        error: 'That name is already saved.',
        code: 'NAME_EXISTS',
        displayName: existing.display_name,
      });
      return;
    }

    const user = await db.createUser(name, password);
    const session = await db.createSession(user.id, SESSION_TTL_HOURS);
    sendJson(
      res,
      201,
      { user, message: 'Account created!' },
      { 'Set-Cookie': makeSessionCookie(session.token) }
    );
    return;
  }

  if (method === 'POST' && pathname === '/api/auth/login') {
    const body = await readJsonBody(req);
    const name = String(body.name || '').trim();
    const password = String(body.password || '');

    if (!name) {
      sendJson(res, 400, { error: 'Please enter your name.', code: 'INVALID_NAME' });
      return;
    }
    if (password.length < 4) {
      sendJson(res, 400, { error: 'Password must be at least 4 characters.', code: 'INVALID_PASSWORD_LENGTH' });
      return;
    }

    const record = await db.findUserByName(name);
    if (!record) {
      sendJson(res, 404, { error: 'No account found with that name.', code: 'USER_NOT_FOUND' });
      return;
    }

    if (!db.verifyPassword(password, record.password_salt, record.password_hash, record.password_version)) {
      sendJson(res, 401, {
        error: 'Incorrect password. Tap the eye icon to check it, or reset below.',
        code: 'INVALID_PASSWORD',
      });
      return;
    }

    // Transparently upgrade any pre-.env v1 password hash to peppered v2
    await db.upgradePasswordIfLegacy(record, password);

    const session = await db.createSession(record.id, SESSION_TTL_HOURS);
    sendJson(
      res,
      200,
      {
        user: {
          id: Number(record.id),
          displayName: record.display_name,
          createdAt: record.created_at,
        },
      },
      { 'Set-Cookie': makeSessionCookie(session.token) }
    );
    return;
  }

  if (method === 'POST' && pathname === '/api/auth/logout') {
    const token = getSessionToken(req);
    await db.deleteSession(token);
    sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearSessionCookie() });
    return;
  }

  if (method === 'POST' && pathname === '/api/auth/reset') {
    if (!ALLOW_ACCOUNT_RESET) {
      sendJson(res, 403, { error: 'Account reset is disabled in this environment.', code: 'RESET_DISABLED' });
      return;
    }
    const body = await readJsonBody(req);
    const name = String(body.name || '').trim();
    if (!name) {
      sendJson(res, 400, { error: 'Please specify the account name to reset.' });
      return;
    }
    const existing = await db.findUserByName(name);
    if (!existing) {
      sendJson(res, 404, { error: 'Account not found.' });
      return;
    }
    await db.deleteUserByName(name);
    sendJson(
      res,
      200,
      { ok: true, resetName: existing.display_name },
      { 'Set-Cookie': clearSessionCookie() }
    );
    return;
  }

  if (method === 'GET' && pathname === '/api/calculations') {
    const auth = await requireAuth(req, res);
    if (!auth) return;
    const calculations = await db.getCalculationsForUser(auth.user.id);
    sendJson(res, 200, { calculations });
    return;
  }

  if (method === 'POST' && pathname === '/api/calculations') {
    const auth = await requireAuth(req, res);
    if (!auth) return;
    const body = await readJsonBody(req);
    const expression = String(body.expression || '').trim();
    const result = String(body.result || '').trim();

    if (!expression || !result || expression.length > 100 || result.length > 60) {
      sendJson(res, 400, { error: 'Invalid calculation entry.' });
      return;
    }

    const calculation = await db.addCalculation(auth.user.id, expression, result);
    sendJson(res, 201, { calculation });
    return;
  }

  if (method === 'DELETE' && pathname === '/api/calculations') {
    const auth = await requireAuth(req, res);
    if (!auth) return;
    const deleted = await db.clearCalculationsForUser(auth.user.id);
    sendJson(res, 200, { ok: true, deleted });
    return;
  }

  const calcMatch = pathname.match(/^\/api\/calculations\/(\d+)$/);
  if (method === 'DELETE' && calcMatch) {
    const auth = await requireAuth(req, res);
    if (!auth) return;
    const calcId = Number(calcMatch[1]);
    const deleted = await db.deleteCalculationForUser(auth.user.id, calcId);
    if (!deleted) {
      sendJson(res, 404, { error: 'History item not found.' });
      return;
    }
    sendJson(res, 200, { ok: true });
    return;
  }

  sendJson(res, 404, { error: 'API route not found.' });
}

// ---------------- Server ----------------
const server = http.createServer(async (req, res) => {
  try {
    const parsedUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = parsedUrl.pathname;

    if (pathname.startsWith('/api/')) {
      await handleApi(req, res, pathname);
      return;
    }
    serveStatic(req, res, pathname);
  } catch (err) {
    const status = err && Number.isInteger(err.statusCode) ? err.statusCode : 500;
    const message = status >= 500 ? 'Internal server error.' : err.message;
    if (status >= 500) console.error('[LeafCalc Server Error]', err);
    sendJson(res, status, { error: message });
  }
});

async function shutdown() {
  await new Promise((resolve) => server.close(resolve));
  await db.closeDb();
  process.exit(0);
}

process.on('SIGINT', () => shutdown().catch(() => process.exit(1)));
process.on('SIGTERM', () => shutdown().catch(() => process.exit(1)));

server.listen(PORT, HOST, () => {
  console.log(`LeafCalc (${NODE_ENV}) running at http://${HOST === '127.0.0.1' ? 'localhost' : HOST}:${PORT}`);
  console.log('PostgreSQL database: connected');
});
