const db = require('../lib/db');

export default async function handler(req, res) {
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ profiles: await db.listProfiles() }));
}
