'use strict';

const crypto = require('node:crypto');
const { Pool } = require('pg');
const { loadEnv, requireSecret, getInt } = require('./env');

loadEnv();

const SESSION_SECRET = requireSecret('SESSION_SECRET', 32);
const PASSWORD_PEPPER = requireSecret('PASSWORD_PEPPER', 32);
const HISTORY_LIMIT = Math.max(1, Math.min(200, getInt('HISTORY_LIMIT', 30)));

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error(
    'Missing DATABASE_URL in environment. Set it to your PostgreSQL connection string ' +
    '(Render managed database, Supabase, Neon, etc.).'
  );
}

const pool = new Pool({ connectionString });

let initialized = false;
async function init() {
  if (initialized) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      name_key TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      password_salt TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      password_version INTEGER NOT NULL DEFAULT 2,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      expires_at TIMESTAMPTZ NOT NULL
    );

    CREATE TABLE IF NOT EXISTS calculations (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expression TEXT NOT NULL,
      result TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_calculations_user_id
      ON calculations(user_id, id DESC);

    CREATE INDEX IF NOT EXISTS idx_sessions_expires_at
      ON sessions(expires_at);
  `);
  initialized = true;
}

const initPromise = init();

// ---------------- Password & Token Helpers (sync, no DB) ----------------
function normalizeName(name) {
  return String(name || '').trim().toLowerCase();
}

function hashPasswordLegacy(password, salt) {
  return crypto.scryptSync(String(password), String(salt), 64).toString('hex');
}

function hashPasswordPeppered(password, salt) {
  const pepperedInput = crypto
    .createHmac('sha256', PASSWORD_PEPPER)
    .update(String(password))
    .digest('hex');
  return crypto.scryptSync(pepperedInput, String(salt), 64).toString('hex');
}

function createPasswordRecord(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = hashPasswordPeppered(password, salt);
  return { salt, hash, version: 2 };
}

function timingSafeHexEqual(aHex, bHex) {
  const actual = Buffer.from(String(aHex), 'hex');
  const expected = Buffer.from(String(bHex), 'hex');
  if (actual.length === 0 || actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

function verifyPassword(password, salt, expectedHash, version = 2) {
  const candidate = Number(version) === 1
    ? hashPasswordLegacy(password, salt)
    : hashPasswordPeppered(password, salt);
  return timingSafeHexEqual(candidate, expectedHash);
}

// Keyed HMAC-SHA256 using SESSION_SECRET from .env so stolen DB rows cannot match tokens offline
function hashToken(token) {
  return crypto.createHmac('sha256', SESSION_SECRET).update(String(token)).digest('hex');
}

// ---------------- Async Data Operations ----------------
async function getStats() {
  await initPromise;
  const { rows } = await pool.query('SELECT COUNT(*) AS count FROM users');
  return { usersCount: Number(rows[0].count) };
}

async function listProfiles() {
  await initPromise;
  const { rows } = await pool.query(
    'SELECT display_name AS displayName FROM users ORDER BY display_name COLLATE "en-x-icu" ASC'
  );
  return rows.map((row) => ({ displayName: row.displayName }));
}

async function findUserByName(name) {
  await initPromise;
  const { rows } = await pool.query(
    'SELECT id, name_key, display_name, password_salt, password_hash, password_version, created_at FROM users WHERE name_key = $1',
    [normalizeName(name)]
  );
  return rows[0] || null;
}

async function createUser(name, password) {
  await initPromise;
  const displayName = String(name).trim();
  const nameKey = normalizeName(displayName);
  const { salt, hash, version } = createPasswordRecord(password);
  const { rows } = await pool.query(
    'INSERT INTO users (name_key, display_name, password_salt, password_hash, password_version) VALUES ($1, $2, $3, $4, $5) RETURNING id, created_at',
    [nameKey, displayName, salt, hash, version]
  );
  const row = rows[0];
  return {
    id: Number(row.id),
    displayName,
    createdAt: row.created_at,
  };
}

async function upgradePasswordIfLegacy(userRecord, password) {
  if (!userRecord || Number(userRecord.password_version) >= 2) return false;
  const { salt, hash, version } = createPasswordRecord(password);
  await pool.query(
    'UPDATE users SET password_salt = $1, password_hash = $2, password_version = $3 WHERE id = $4',
    [salt, hash, version, userRecord.id]
  );
  return true;
}

async function deleteUserByName(name) {
  await initPromise;
  const result = await pool.query('DELETE FROM users WHERE name_key = $1', [normalizeName(name)]);
  return result.rowCount > 0;
}

async function createSession(userId, ttlHours = 24 * 7) {
  await initPromise;
  await pool.query("DELETE FROM sessions WHERE expires_at <= NOW()");
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(token);
  const expiresAt = new Date(Date.now() + ttlHours * 60 * 60 * 1000).toISOString();
  await pool.query(
    'INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)',
    [tokenHash, userId, expiresAt]
  );
  return { token, expiresAt };
}

async function getSessionUser(token) {
  if (!token) return null;
  await initPromise;
  const { rows } = await pool.query(`
    SELECT u.id, u.display_name AS displayName, u.created_at AS createdAt, s.expires_at AS expiresAt
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = $1 AND s.expires_at > NOW()
  `, [hashToken(token)]);
  if (!rows[0]) return null;
  const row = rows[0];
  return {
    id: Number(row.id),
    displayName: row.displayName,
    createdAt: row.createdAt,
  };
}

async function deleteSession(token) {
  if (!token) return;
  await initPromise;
  await pool.query('DELETE FROM sessions WHERE token_hash = $1', [hashToken(token)]);
}

async function getCalculationsForUser(userId) {
  await initPromise;
  const { rows } = await pool.query(
    `SELECT id, expression, result, created_at AS createdAt
     FROM calculations
     WHERE user_id = $1
     ORDER BY id DESC
     LIMIT $2`,
    [userId, HISTORY_LIMIT]
  );
  return rows;
}

async function addCalculation(userId, expression, result) {
  await initPromise;
  const { rows } = await pool.query(
    `INSERT INTO calculations (user_id, expression, result)
     VALUES ($1, $2, $3)
     RETURNING id, expression, result, created_at AS createdAt`,
    [userId, expression, result]
  );
  return rows[0];
}

async function deleteCalculationForUser(userId, calcId) {
  await initPromise;
  const result = await pool.query(
    'DELETE FROM calculations WHERE id = $1 AND user_id = $2',
    [calcId, userId]
  );
  return result.rowCount > 0;
}

async function clearCalculationsForUser(userId) {
  await initPromise;
  const result = await pool.query('DELETE FROM calculations WHERE user_id = $1', [userId]);
  return result.rowCount;
}

async function closeDb() {
  await pool.end();
}

module.exports = {
  normalizeName,
  verifyPassword,
  upgradePasswordIfLegacy,
  getStats,
  listProfiles,
  findUserByName,
  createUser,
  deleteUserByName,
  createSession,
  getSessionUser,
  deleteSession,
  getCalculationsForUser,
  addCalculation,
  deleteCalculationForUser,
  clearCalculationsForUser,
  closeDb,
};
