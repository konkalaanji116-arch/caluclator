const db = require('../../lib/db');

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json');
  if (req.method !== 'POST') {
    res.statusCode = 405;
    return res.end(JSON.stringify({ error: 'Method not allowed' }));
  }
  let body;
  try { body = JSON.parse(req.body || '{}'); } catch {
    res.statusCode = 400;
    return res.end(JSON.stringify({ error: 'Invalid JSON' }));
  }
  const name = String(body.name || '').trim();
  const password = String(body.password || '');
  if (!name) {
    res.statusCode = 400;
    return res.end(JSON.stringify({ error: 'Enter your name', code: 'INVALID_NAME' }));
  }
  if (password.length < 4) {
    res.statusCode = 400;
    return res.end(JSON.stringify({ error: 'Password too short', code: 'INVALID_PASSWORD_LENGTH' }));
  }
  const record = await db.findUserByName(name);
  if (!record) {
    res.statusCode = 404;
    return res.end(JSON.stringify({ error: 'No account found', code: 'USER_NOT_FOUND' }));
  }
  if (!db.verifyPassword(password, record.password_salt, record.password_hash, record.password_version)) {
    res.statusCode = 401;
    return res.end(JSON.stringify({ error: 'Incorrect password', code: 'INVALID_PASSWORD' }));
  }
  await db.upgradePasswordIfLegacy(record, password);
  const session = await db.createSession(record.id);
  res.setHeader('Set-Cookie', `leafcalc_session=${session.token}; HttpOnly; SameSite=Lax; Path=/`);
  res.end(JSON.stringify({ user: { id: Number(record.id), displayName: record.display_name, createdAt: record.created_at } }));
}
