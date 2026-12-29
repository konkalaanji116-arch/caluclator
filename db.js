'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { loadEnv, requireSecret, getInt } = require('./env');

loadEnv();

const SESSION_SECRET = requireSecret('SESSION_SECRET', 32);
const PASSWORD_PEPPER = requireSecret('PASSWORD_PEPPER', 32);
const HISTORY_LIMIT = Math.max(1, Math.min(200, getInt('HISTORY_LIMIT', 30)));

const DATA_DIR = path.join(__dirname, 'data');
const DB_PATH = process.env.DB_PATH
  ? path.resolve(__dirname, process.env.DB_PATH)
  : path.join(DATA_DIR, 'leafcalc.db');

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new DatabaseSync(DB_PATH);

// Enable WAL mode & foreign keys for integrity and durability
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name_key TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    password_salt TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    password_version INTEGER NOT NULL DEFAULT 2,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    expires_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS calculations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    expression TEXT NOT NULL,
    result TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_calculations_user_id
    ON calculations(user_id, id DESC);

  CREATE INDEX IF NOT EXISTS idx_sessions_expires_at
    ON sessions(expires_at);
`);

// Safe migration for databases created before password_version (v1 -> v2 peppered hashing)
const userColumns = db.prepare('PRAGMA table_info(users)').all();
if (!userColumns.some((col) => col.name === 'password_version')) {
  db.exec('ALTER TABLE users ADD COLUMN password_version INTEGER NOT NULL DEFAULT 1');
}

// ---------------- Password & Token Helpers ----------------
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

// ---------------- Prepared Statements ----------------
const stmts = {
  countUsers: db.prepare('SELECT COUNT(*) AS count FROM users'),
  listProfiles: db.prepare('SELECT display_name AS displayName FROM users ORDER BY display_name COLLATE NOCASE ASC'),
  findUserByKey: db.prepare(
    'SELECT id, name_key, display_name, password_salt, password_hash, password_version, created_at FROM users WHERE name_key = ?'
  ),
  insertUser: db.prepare(
    'INSERT INTO users (name_key, display_name, password_salt, password_hash, password_version) VALUES (?, ?, ?, ?, ?)'
  ),
  upgradeUserPassword: db.prepare(
    'UPDATE users SET password_salt = ?, password_hash = ?, password_version = ? WHERE id = ?'
  ),
  deleteUserByKey: db.prepare('DELETE FROM users WHERE name_key = ?'),

  insertSession: db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)'),
  findSessionUser: db.prepare(`
    SELECT u.id, u.display_name AS displayName, u.created_at AS createdAt, s.expires_at AS expiresAt
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > datetime('now')
  `),
  deleteSession: db.prepare('DELETE FROM sessions WHERE token_hash = ?'),
  purgeExpiredSessions: db.prepare("DELETE FROM sessions WHERE expires_at <= datetime('now')"),

  listCalculations: db.prepare(`
    SELECT id, expression, result, created_at AS createdAt
    FROM calculations
    WHERE user_id = ?
    ORDER BY id DESC
    LIMIT ?
  `),
  insertCalculation: db.prepare(`
    INSERT INTO calculations (user_id, expression, result)
    VALUES (?, ?, ?)
  `),
  findCalculationById: db.prepare(`
    SELECT id, expression, result, created_at AS createdAt
    FROM calculations
    WHERE id = ? AND user_id = ?
  `),
  deleteCalculation: db.prepare('DELETE FROM calculations WHERE id = ? AND user_id = ?'),
  clearCalculations: db.prepare('DELETE FROM calculations WHERE user_id = ?'),
};

stmts.purgeExpiredSessions.run();

// ---------------- Exported Data Operations ----------------
function getStats() {
  const row = stmts.countUsers.get();
  return { usersCount: Number(row.count) };
}

function listProfiles() {
  return stmts.listProfiles.all().map((row) => ({ displayName: row.displayName }));
}

function findUserByName(name) {
  return stmts.findUserByKey.get(normalizeName(name)) || null;
}

function createUser(name, password) {
  const displayName = String(name).trim();
  const nameKey = normalizeName(displayName);
  const { salt, hash, version } = createPasswordRecord(password);
  const info = stmts.insertUser.run(nameKey, displayName, salt, hash, version);
  return {
    id: Number(info.lastInsertRowid),
    displayName,
    createdAt: new Date().toISOString(),
  };
}

function upgradePasswordIfLegacy(userRecord, password) {
  if (!userRecord || Number(userRecord.password_version) >= 2) return false;
  const { salt, hash, version } = createPasswordRecord(password);
  stmts.upgradeUserPassword.run(salt, hash, version, userRecord.id);
  return true;
}

function deleteUserByName(name) {
  const info = stmts.deleteUserByKey.run(normalizeName(name));
  return info.changes > 0;
}

function createSession(userId, ttlHours = 24 * 7) {
  stmts.purgeExpiredSessions.run();
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(token);
  const expiresAt = new Date(Date.now() + ttlHours * 60 * 60 * 1000)
    .toISOString()
    .replace('T', ' ')
    .slice(0, 19);
  stmts.insertSession.run(tokenHash, userId, expiresAt);
  return { token, expiresAt };
}

function getSessionUser(token) {
  if (!token) return null;
  const row = stmts.findSessionUser.get(hashToken(token));
  if (!row) return null;
  return {
    id: Number(row.id),
    displayName: row.displayName,
    createdAt: row.createdAt,
  };
}

function deleteSession(token) {
  if (!token) return;
  stmts.deleteSession.run(hashToken(token));
}

function getCalculationsForUser(userId) {
  return stmts.listCalculations.all(userId, HISTORY_LIMIT);
}

function addCalculation(userId, expression, result) {
  const info = stmts.insertCalculation.run(userId, expression, result);
  return stmts.findCalculationById.get(Number(info.lastInsertRowid), userId);
}

function deleteCalculationForUser(userId, calcId) {
  const info = stmts.deleteCalculation.run(calcId, userId);
  return info.changes > 0;
}

function clearCalculationsForUser(userId) {
  const info = stmts.clearCalculations.run(userId);
  return info.changes;
}

function closeDb() {
  db.close();
}

module.exports = {
  DB_PATH,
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
