const db = require('../lib/db');

export default async function handler(req, res) {
  const stats = await db.getStats();
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ ok: true, database: 'postgresql', ...stats }));
}
