const db = require('../../../lib/db');

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json');
  const cookies = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    cookies[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
  }
  const user = await db.getSessionUser(cookies.leafcalc_session || null);
  if (!user) {
    res.statusCode = 401;
    return res.end(JSON.stringify({ error: 'Unauthorized' }));
  }
  if (req.method !== 'DELETE') {
    res.statusCode = 405;
    return res.end(JSON.stringify({ error: 'Method not allowed' }));
  }
  const calcId = Number(req.query.id);
  const deleted = await db.deleteCalculationForUser(user.id, calcId);
  if (!deleted) {
    res.statusCode = 404;
    return res.end(JSON.stringify({ error: 'Not found' }));
  }
  res.end(JSON.stringify({ ok: true }));
}
