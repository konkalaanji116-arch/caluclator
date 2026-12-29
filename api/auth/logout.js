const db = require('../../lib/db');

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json');
  const cookies = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    cookies[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
  }
  await db.deleteSession(cookies.leafcalc_session || null);
  res.setHeader('Set-Cookie', 'leafcalc_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0');
  res.end(JSON.stringify({ ok: true }));
}
