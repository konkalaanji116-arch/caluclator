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
  if (!name || name.length > 40) {
    res.statusCode = 400;
    return res.end(JSON.stringify({ error: 'Invalid name', code: 'INVALID_NAME' }));
  }
  if (password.length < 4 || password.length > 128) {
    res.statusCode = 400;
    return res.end(JSON.stringify({ error: 'Invalid password length', code: 'INVALID_PASSWORD_LENGTH' }));
  }
  const existing = await db.findUserByName(name);
  if (existing) {
    res.statusCode = 409;
    return res.end(JSON.stringify({ error: 'Name exists', code: 'NAME_EXISTS', displayName: existing.display_name }));
  }
  const user = await db.createUser(name, password);
  const session = await db.createSession(user.id);
  res.setHeader('Set-Cookie', `leafcalc_session=${session.token}; HttpOnly; SameSite=Lax; Path=/`);
  res.statusCode = 201;
  res.end(JSON.stringify({ user, message: 'Account created!' }));
}
