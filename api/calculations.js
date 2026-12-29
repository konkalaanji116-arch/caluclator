const db = require('../../lib/db');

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

  if (req.method === 'GET') {
    const calculations = await db.getCalculationsForUser(user.id);
    return res.end(JSON.stringify({ calculations }));
  }
  if (req.method === 'POST') {
    let body;
    try { body = JSON.parse(req.body || '{}'); } catch {
      res.statusCode = 400;
      return res.end(JSON.stringify({ error: 'Invalid JSON' }));
    }
    const expression = String(body.expression || '').trim();
    const result = String(body.result || '').trim();
    if (!expression || !result || expression.length > 100 || result.length > 60) {
      res.statusCode = 400;
      return res.end(JSON.stringify({ error: 'Invalid calculation entry' }));
    }
    const calculation = await db.addCalculation(user.id, expression, result);
    res.statusCode = 201;
    return res.end(JSON.stringify({ calculation }));
  }
  if (req.method === 'DELETE') {
    const deleted = await db.clearCalculationsForUser(user.id);
    return res.end(JSON.stringify({ ok: true, deleted }));
  }
  res.statusCode = 405;
  res.end(JSON.stringify({ error: 'Method not allowed' }));
}
