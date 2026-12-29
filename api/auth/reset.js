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
  if (!name) {
    res.statusCode = 400;
    return res.end(JSON.stringify({ error: 'Specify account name' }));
  }
  const existing = await db.findUserByName(name);
  if (!existing) {
    res.statusCode = 404;
    return res.end(JSON.stringify({ error: 'Account not found' }));
  }
  await db.deleteUserByName(name);
  res.setHeader('Set-Cookie', 'leafcalc_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
  res.end(JSON.stringify({ ok: true, resetName: existing.display_name }));
}
