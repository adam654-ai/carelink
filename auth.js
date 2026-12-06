const crypto = require('crypto');
const { promisify } = require('util');
const db = require('./db');
const scrypt = promisify(crypto.scrypt);

// scrypt runs on the thread pool (async), so one login never freezes the whole server.
// Same salt:hash format and parameters as before, so existing users keep working.
async function hash(pw) { const salt = crypto.randomBytes(16).toString('hex'); return salt + ':' + (await scrypt(pw, salt, 32)).toString('hex'); }
async function verify(pw, stored) {
  const [salt, h] = stored.split(':');
  const x = await scrypt(pw, salt, 32);
  const hb = Buffer.from(h, 'hex');
  return hb.length === x.length && crypto.timingSafeEqual(hb, x);
}
// used when the email does not exist, so "unknown email" takes as long as "wrong password"
const DUMMY = crypto.randomBytes(16).toString('hex') + ':' + crypto.randomBytes(32).toString('hex');
const verifyDummy = pw => verify(pw, DUMMY).catch(() => false);

const sha = t => crypto.createHash('sha256').update(t).digest('hex');
const SESSION_DAYS = 7;
function login(user) {
  const token = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions(token,user_id) VALUES(?,?)').run(sha(token), user.id); // only the hash is stored
  return token;
}
function logout(token) { db.prepare('DELETE FROM sessions WHERE token=?').run(sha(token)); }
function cleanup() {
  db.prepare("DELETE FROM sessions WHERE created_at < datetime('now', ?)").run(`-${SESSION_DAYS} days`);
  db.prepare('DELETE FROM rate_hits WHERE ts < ?').run(Date.now() - 3600e3);
}
cleanup();
setInterval(() => { try { cleanup(); } catch (e) { console.error('cleanup failed:', e.message); } }, 3600e3).unref();

// ----- rate limiting (stored in SQLite, shared by every process using the same DB file) -----
const tooMany = (res, windowMs) => res.set('Retry-After', String(Math.ceil(windowMs / 1000))).status(429).json({ error: 'Too many attempts. Try again in a few minutes.' });
function blocked(key, limit, windowMs) { return db.prepare('SELECT COUNT(*) n FROM rate_hits WHERE key=? AND ts>?').get(key, Date.now() - windowMs).n >= limit; }
function record(key) { db.prepare('INSERT INTO rate_hits(key,ts) VALUES(?,?)').run(key, Date.now()); }

const authenticate = (req, _res, next) => {
  const t = (req.headers.authorization || '').replace('Bearer ', '');
  req.user = t ? db.prepare("SELECT u.id,u.name,u.email,u.role,u.phone FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=? AND s.created_at >= datetime('now', ?)").get(sha(t), `-${SESSION_DAYS} days`) || null : null;
  next();
};
const requireRole = (...roles) => (req, res, next) => {
  if (!req.user) return res.status(401).json({ error: 'Please log in' });
  if (!roles.includes(req.user.role)) return res.status(403).json({ error: 'Not allowed' });
  next();
};
module.exports = { hash, verify, verifyDummy, login, logout, blocked, record, tooMany, authenticate, requireRole, SESSION_DAYS };
