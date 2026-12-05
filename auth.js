const crypto = require('crypto');
const db = require('./db');
function hash(pw) { const salt = crypto.randomBytes(16).toString('hex'); return salt + ':' + crypto.scryptSync(pw, salt, 32).toString('hex'); }
function verify(pw, stored) { const [salt, h] = stored.split(':'); const x = crypto.scryptSync(pw, salt, 32).toString('hex'); return crypto.timingSafeEqual(Buffer.from(h, 'hex'), Buffer.from(x, 'hex')); }
function login(user) { const token = crypto.randomBytes(24).toString('hex'); db.prepare('INSERT INTO sessions(token,user_id) VALUES(?,?)').run(token, user.id); return token; }
function authenticate(req, _res, next) {
  const t = (req.headers.authorization || '').replace('Bearer ', '');
  req.user = t ? db.prepare('SELECT u.id,u.name,u.email,u.role,u.phone FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=?').get(t) : null;
  next();
}
const requireRole = (...roles) => (req, res, next) => {
  if (!req.user) return res.status(401).json({ error: 'Please log in' });
  if (!roles.includes(req.user.role)) return res.status(403).json({ error: 'Not allowed' });
  next();
};
module.exports = { hash, verify, login, authenticate, requireRole };
