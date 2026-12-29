'use strict';

const fs = require('node:fs');
const path = require('node:path');

function stripQuotes(value) {
  if (
    (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
    (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
  ) {
    return value.slice(1, -1);
  }
  return value;
}

function loadEnv(envFilePath = path.join(__dirname, '.env')) {
  const loadedKeys = [];
  if (fs.existsSync(envFilePath)) {
    const content = fs.readFileSync(envFilePath, 'utf8');
    const lines = content.split(/\r?\n/);

    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;

      const withoutExport = trimmed.startsWith('export ') ? trimmed.slice(7).trim() : trimmed;
      const eqIndex = withoutExport.indexOf('=');
      if (eqIndex <= 0) continue;

      const key = withoutExport.slice(0, eqIndex).trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;

      const rawValue = withoutExport.slice(eqIndex + 1).trim();
      const value = stripQuotes(rawValue);

      // Standard dotenv precedence: do not override variables already set in the environment
      if (process.env[key] === undefined) {
        process.env[key] = value;
        loadedKeys.push(key);
      }
    }
  }

  return {
    envFilePath,
    fileFound: fs.existsSync(envFilePath),
    loadedKeys,
  };
}

function requireSecret(name, minLength = 32) {
  const value = process.env[name];
  if (!value || value.length < minLength) {
    throw new Error(
      `Missing or too-short secret "${name}" in .env (must be at least ${minLength} characters). ` +
      'Copy .env.example to .env and generate strong random secrets.'
    );
  }
  if (/^change[-_ ]?me|^replace[-_ ]?me|^your[-_ ]?/i.test(value)) {
    throw new Error(`Secret "${name}" still uses a placeholder value. Replace it in .env.`);
  }
  return value;
}

function getBool(name, fallback = false) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return /^(true|1|yes)$/i.test(raw.trim());
}

function getInt(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const num = Number.parseInt(raw, 10);
  return Number.isFinite(num) ? num : fallback;
}

function getList(name, fallback = []) {
  const raw = process.env[name];
  if (!raw || !raw.trim()) return fallback;
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

module.exports = {
  loadEnv,
  requireSecret,
  getBool,
  getInt,
  getList,
};
