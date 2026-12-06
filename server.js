const express = require('express');
const path = require('path');
const db = require('./db');
const A = require('./auth');
const { slotsFor, today, isDate, isTime, isPast } = require('./slots');
const { hash, verify, verifyDummy, login, logout, authenticate, requireRole } = A;

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', process.env.TRUST_PROXY ? 1 : false);

// ---------- security headers (all responses) ----------
app.use((_req, res, next) => {
  res.set({
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer',
  });
  next();
});

// ---------- static files: served BEFORE the auth middleware, so CSS/JS never trigger a session query ----------
app.use(express.static(path.join(__dirname, 'public'), {
  etag: true,
  setHeaders(res, file) {
    // HTML always revalidates; CSS/JS are cached for 5 min (and revalidated by ETag after that) so edits show up quickly.
    res.set('Cache-Control', file.endsWith('.html') ? 'no-cache' : 'public, max-age=300, must-revalidate');
  },
}));

// ---------- API only from here ----------
app.use('/api', (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); }); // never cache API data
app.use(express.json({ limit: '20kb' }));
app.use('/api', (err, _req, res, next) => err ? res.status(400).json({ error: 'Invalid request body' }) : next());
app.use('/api', authenticate);

const wrap = fn => async (req, res) => {
  try { await fn(req, res); }
  catch (e) { console.error(`[${req.method} ${req.path}]`, e.message); res.status(500).json({ error: 'Something went wrong. Please try again.' }); } // details stay in the server log
};
const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });
const str = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const opt = (v, max) => v == null || v === '' || (typeof v === 'string' && v.length <= max);
const isId = v => Number.isInteger(Number(v)) && Number(v) > 0 && String(v).length < 12;
const isEmail = s => typeof s === 'string' && s.length <= 150 && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s);
const isUnique = e => /UNIQUE constraint failed/.test(e.message || '');
const clean = v => (v == null || v === '' ? null : String(v).trim());

// pagination: ?page=1&limit=10 (limit capped at 50)
function paging(req, def = 10) {
  const page = Math.max(1, parseInt(req.query.page) || 1);
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit) || def));
  return { page, limit, offset: (page - 1) * limit };
}
const paged = (items, total, { page, limit }) => ({ items, total, page, pages: Math.max(1, Math.ceil(total / limit)) });

// ---------- Auth ----------
const LOGIN_LIMIT = () => Number(process.env.LOGIN_LIMIT) || 10;
app.post('/api/register', wrap(async (req, res) => {
  const ipKey = 'register:' + req.ip;
  if (A.blocked(ipKey, Number(process.env.REGISTER_LIMIT) || 10, 3600e3)) return A.tooMany(res, 3600e3);
  A.record(ipKey);
  const { name, email, phone, password } = req.body;
  if (!str(name, 100) || !isEmail(email) || !opt(phone, 30) || !str(password, 100) || password.length < 8) return bad(res, 'Name, valid email and password (8+ chars) are required');
  const mail = email.toLowerCase();
  if (db.prepare('SELECT 1 FROM users WHERE email=?').get(mail)) return bad(res, 'Email already registered', 409);
  const pw = await hash(password);
  let id;
  try {
    // user + profile are saved together or not at all
    id = db.tx(() => {
      const r = db.prepare("INSERT INTO users(name,email,phone,password_hash,role) VALUES(?,?,?,?,'patient')").run(name.trim(), mail, clean(phone), pw);
      db.prepare('INSERT INTO patient_profiles(user_id) VALUES(?)').run(r.lastInsertRowid);
      return Number(r.lastInsertRowid);
    });
  } catch (e) { if (isUnique(e)) return bad(res, 'Email already registered', 409); throw e; }
  const user = { id, name: name.trim(), email: mail, role: 'patient' };
  res.json({ token: login(user), user });
}));
app.post('/api/login', wrap(async (req, res) => {
  const { email, password } = req.body;
  const ipKey = 'login-ip:' + req.ip;
  const mailKey = 'login:' + req.ip + ':' + String(email).toLowerCase().slice(0, 150);
  if (A.blocked(mailKey, LOGIN_LIMIT(), 10 * 60e3) || A.blocked(ipKey, LOGIN_LIMIT() * 5, 10 * 60e3)) return A.tooMany(res, 10 * 60e3);
  const ok = typeof email === 'string' && typeof password === 'string' && password.length <= 100;
  const u = ok ? db.prepare('SELECT * FROM users WHERE email=?').get(email.toLowerCase()) : null;
  const valid = u ? await verify(password, u.password_hash) : (ok && await verifyDummy(password), false);
  if (!valid) { A.record(mailKey); A.record(ipKey); return bad(res, 'Wrong email or password', 401); } // only failures count
  res.json({ token: login(u), user: { id: u.id, name: u.name, email: u.email, role: u.role } });
}));
app.post('/api/logout', wrap((req, res) => { logout((req.headers.authorization || '').replace('Bearer ', '')); res.json({ ok: true }); }));
app.get('/api/me', requireRole('patient', 'doctor', 'admin'), wrap((req, res) => res.json(req.user)));

// ---------- Public: specialties, clinics, doctors ----------
app.get('/api/specialties', wrap((_q, res) => res.json(db.prepare('SELECT * FROM specialties ORDER BY name').all())));
app.get('/api/clinics', wrap((_q, res) => res.json(db.prepare('SELECT * FROM clinics ORDER BY name').all())));
app.get('/api/areas', wrap((_q, res) => res.json(db.prepare('SELECT DISTINCT area FROM clinics ORDER BY area').all().map(r => r.area))));
// ratings are computed once per doctor with a JOIN (no sub-query per row)
const DOC_FROM = `FROM doctors d JOIN users u ON u.id=d.user_id JOIN specialties s ON s.id=d.specialty_id JOIN clinics c ON c.id=d.clinic_id
  LEFT JOIN (SELECT doctor_id, ROUND(AVG(rating),1) rating, COUNT(*) review_count FROM reviews GROUP BY doctor_id) r ON r.doctor_id=d.id`;
const DOC_COLS = `d.id, u.name, d.bio, d.fee, s.id specialty_id, s.name specialty, c.id clinic_id, c.name clinic, c.area, r.rating, COALESCE(r.review_count,0) review_count`;
const likeEsc = s => s.replace(/[\\%_]/g, m => '\\' + m);
app.get('/api/doctors', wrap((req, res) => {
  const { q, specialty, area } = req.query;
  if ([q, specialty, area].some(v => v !== undefined && typeof v !== 'string') || (q && q.length > 100)) return bad(res, 'Invalid search');
  let where = ' WHERE d.active=1'; const p = [];
  if (q) { where += " AND u.name LIKE ? ESCAPE '\\'"; p.push(`%${likeEsc(q.trim())}%`); }
  if (specialty) { if (!isId(specialty)) return bad(res, 'Invalid specialty'); where += ' AND d.specialty_id=?'; p.push(Number(specialty)); }
  if (area) { where += ' AND c.area=?'; p.push(area); }
  const pg = paging(req, 12);
  const total = db.prepare('SELECT COUNT(*) n ' + DOC_FROM + where).get(...p).n;
  const items = db.prepare(`SELECT ${DOC_COLS} ${DOC_FROM}${where} ORDER BY u.name LIMIT ? OFFSET ?`).all(...p, pg.limit, pg.offset);
  res.json(paged(items, total, pg));
}));
app.get('/api/doctors/:id', wrap((req, res) => {
  if (!isId(req.params.id)) return bad(res, 'Doctor not found', 404);
  const d = db.prepare(`SELECT ${DOC_COLS} ${DOC_FROM} WHERE d.id=? AND d.active=1`).get(req.params.id);
  if (!d) return bad(res, 'Doctor not found', 404);
  d.reviews = db.prepare('SELECT r.rating,r.comment,r.created_at,u.name patient FROM reviews r JOIN users u ON u.id=r.patient_id WHERE r.doctor_id=? ORDER BY r.id DESC LIMIT 20').all(d.id);
  d.schedule = db.prepare('SELECT weekday,start_time,end_time FROM schedules WHERE doctor_id=? ORDER BY weekday,start_time').all(d.id);
  res.json(d);
}));
app.get('/api/doctors/:id/slots', wrap((req, res) => {
  if (!isId(req.params.id)) return res.json([]);
  res.json(slotsFor(Number(req.params.id), req.query.date));
}));

// ---------- Patient ----------
const patient = requireRole('patient');
app.get('/api/profile', patient, wrap((req, res) => {
  res.json({ ...req.user, ...db.prepare('SELECT birth_date,gender,chronic_diseases,allergies FROM patient_profiles WHERE user_id=?').get(req.user.id) });
}));
app.put('/api/profile', patient, wrap((req, res) => {
  const { name, phone, birth_date, gender, chronic_diseases, allergies } = req.body;
  if (!str(name, 100) || !opt(phone, 30) || !opt(gender, 10) || !opt(chronic_diseases, 1000) || !opt(allergies, 1000) || (birth_date && (!isDate(birth_date) || birth_date > today()))) return bad(res, 'Invalid profile data');
  db.tx(() => {
    db.prepare('UPDATE users SET name=?, phone=? WHERE id=?').run(name.trim(), clean(phone), req.user.id);
    db.prepare('UPDATE patient_profiles SET birth_date=?, gender=?, chronic_diseases=?, allergies=? WHERE user_id=?').run(clean(birth_date), clean(gender), clean(chronic_diseases), clean(allergies), req.user.id);
  });
  res.json({ ok: true });
}));
const APPT_SQL = `SELECT a.id,a.date,a.time,a.status,a.reason,a.diagnosis,a.prescription,
  d.id doctor_id, du.name doctor, s.name specialty, c.name clinic, pu.name patient, pu.phone patient_phone, rv.rating
  FROM appointments a JOIN doctors d ON d.id=a.doctor_id JOIN users du ON du.id=d.user_id
  JOIN specialties s ON s.id=d.specialty_id JOIN clinics c ON c.id=d.clinic_id JOIN users pu ON pu.id=a.patient_id
  LEFT JOIN reviews rv ON rv.appointment_id=a.id`;
const STATUSES = ['confirmed', 'completed', 'cancelled'];
// "upcoming" = confirmed and not yet over (clinic time). Everything else is history.
const UPCOMING = "a.status='confirmed' AND (a.date > ? OR (a.date = ? AND a.time > ?))";
function nowParts() { const d = today(); const h = new Date().toLocaleTimeString('en-GB', { timeZone: process.env.CLINIC_TZ || 'Africa/Cairo', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }); return [d, d, h]; }
app.get('/api/my/appointments', patient, wrap((req, res) => {
  const view = req.query.view === 'history' ? 'history' : 'upcoming';
  const pg = paging(req, 10); const np = nowParts();
  const where = view === 'upcoming' ? `a.patient_id=? AND ${UPCOMING}` : `a.patient_id=? AND NOT (${UPCOMING})`;
  const total = db.prepare(`SELECT COUNT(*) n FROM appointments a WHERE ${where}`).get(req.user.id, ...np).n;
  const items = db.prepare(`${APPT_SQL} WHERE ${where} ORDER BY a.date ${view === 'upcoming' ? 'ASC' : 'DESC'}, a.time ${view === 'upcoming' ? 'ASC' : 'DESC'} LIMIT ? OFFSET ?`).all(req.user.id, ...np, pg.limit, pg.offset);
  res.json(paged(items, total, pg));
}));
app.get('/api/my/reminders', patient, wrap((req, res) => {
  const t = today(); const tomorrow = new Date(new Date(t + 'T00:00:00Z').getTime() + 864e5).toISOString().slice(0, 10);
  const np = nowParts();
  res.json(db.prepare(`${APPT_SQL} WHERE a.patient_id=? AND ${UPCOMING} AND a.date<=? ORDER BY a.date,a.time`).all(req.user.id, ...np, tomorrow));
}));
const MAX_UPCOMING = 5;
app.post('/api/appointments', patient, wrap((req, res) => {
  const { doctor_id, date, time, reason } = req.body;
  if (!isId(doctor_id) || !isDate(date) || !isTime(time) || !opt(reason, 500)) return bad(res, 'Invalid booking data');
  try {
    const out = db.tx(() => { // check + insert as one unit, under the write lock
      if (db.prepare(`SELECT COUNT(*) n FROM appointments a WHERE a.patient_id=? AND ${UPCOMING}`).get(req.user.id, ...nowParts()).n >= MAX_UPCOMING) return { err: [`You can have at most ${MAX_UPCOMING} upcoming appointments. Cancel one first.`, 429] };
      const slot = slotsFor(Number(doctor_id), date).find(s => s.time === time); // enforces: not in the past, inside working hours, not on a day off, doctor active, within 90 days
      if (!slot) return { err: ['This time is not available', 400] };
      if (!slot.free) return { err: ['This slot was just taken, pick another', 409] };
      if (db.prepare("SELECT 1 FROM appointments WHERE patient_id=? AND date=? AND time=? AND status='confirmed'").get(req.user.id, date, time)) return { err: ['You already have an appointment at this time', 409] };
      return { id: db.prepare('INSERT INTO appointments(patient_id,doctor_id,date,time,reason) VALUES(?,?,?,?,?)').run(req.user.id, doctor_id, date, time, clean(reason)).lastInsertRowid };
    });
    if (out.err) return bad(res, ...out.err);
    res.json(db.prepare(APPT_SQL + ' WHERE a.id=?').get(out.id));
  } catch (e) { if (isUnique(e)) return bad(res, 'This slot was just taken, pick another', 409); throw e; }
}));
app.put('/api/appointments/:id/reschedule', patient, wrap((req, res) => {
  if (!isId(req.params.id)) return bad(res, 'Appointment not found', 404);
  const { date, time } = req.body;
  if (!isDate(date) || !isTime(time)) return bad(res, 'Invalid date or time');
  try {
    const out = db.tx(() => {
      const a = db.prepare("SELECT * FROM appointments WHERE id=? AND patient_id=? AND status='confirmed'").get(req.params.id, req.user.id);
      if (!a) return { err: ['Appointment not found', 404] };
      if (isPast(a.date, a.time)) return { err: ['This appointment already passed', 400] };
      const slot = slotsFor(a.doctor_id, date).find(s => s.time === time);
      if (!slot || !slot.free) return { err: ['This time is not available', 409] };
      if (db.prepare("SELECT 1 FROM appointments WHERE patient_id=? AND date=? AND time=? AND status='confirmed' AND id<>?").get(req.user.id, date, time, a.id)) return { err: ['You already have an appointment at this time', 409] };
      db.prepare('UPDATE appointments SET date=?, time=? WHERE id=?').run(date, time, a.id);
      return { ok: true };
    });
    if (out.err) return bad(res, ...out.err);
    res.json({ ok: true });
  } catch (e) { if (isUnique(e)) return bad(res, 'This slot was just taken', 409); throw e; }
}));
app.post('/api/appointments/:id/cancel', requireRole('patient', 'admin'), wrap((req, res) => {
  if (!isId(req.params.id)) return bad(res, 'Appointment not found', 404);
  const a = db.prepare("SELECT * FROM appointments WHERE id=? AND status='confirmed'").get(req.params.id);
  if (!a || (req.user.role === 'patient' && a.patient_id !== req.user.id)) return bad(res, 'Appointment not found', 404);
  db.prepare("UPDATE appointments SET status='cancelled' WHERE id=? AND status='confirmed'").run(a.id);
  res.json({ ok: true });
}));
app.post('/api/appointments/:id/review', patient, wrap((req, res) => {
  if (!isId(req.params.id)) return bad(res, 'Appointment not found', 404);
  const rating = Number(req.body.rating);
  if (!opt(req.body.comment, 500) || !Number.isInteger(rating) || rating < 1 || rating > 5) return bad(res, 'Rating must be 1 to 5');
  try {
    const out = db.tx(() => {
      const a = db.prepare('SELECT * FROM appointments WHERE id=? AND patient_id=?').get(req.params.id, req.user.id);
      if (!a) return { err: ['Appointment not found', 404] };
      if (a.status !== 'completed') return { err: ['You can only review a completed visit', 400] };
      if (db.prepare('SELECT 1 FROM reviews WHERE appointment_id=?').get(a.id)) return { err: ['Already reviewed', 409] };
      db.prepare('INSERT INTO reviews(appointment_id,doctor_id,patient_id,rating,comment) VALUES(?,?,?,?,?)').run(a.id, a.doctor_id, req.user.id, rating, clean(req.body.comment));
      return { ok: true };
    });
    if (out.err) return bad(res, ...out.err);
    res.json({ ok: true });
  } catch (e) { if (isUnique(e)) return bad(res, 'Already reviewed', 409); throw e; }
}));

// ---------- Doctor ----------
const doctor = requireRole('doctor');
const myDoc = req => db.prepare('SELECT id FROM doctors WHERE user_id=?').get(req.user.id);
app.get('/api/doctor/today', doctor, wrap((req, res) => {
  res.json(db.prepare(APPT_SQL + " WHERE a.doctor_id=? AND a.date=? AND a.status<>'cancelled' ORDER BY a.time").all(myDoc(req).id, today()));
}));
app.get('/api/doctor/appointments', doctor, wrap((req, res) => {
  const pg = paging(req, 15); const id = myDoc(req).id;
  const st = STATUSES.includes(req.query.status) ? req.query.status : null;
  const where = 'a.doctor_id=?' + (st ? ' AND a.status=?' : ''); const p = st ? [id, st] : [id];
  const total = db.prepare(`SELECT COUNT(*) n FROM appointments a WHERE ${where}`).get(...p).n;
  res.json(paged(db.prepare(`${APPT_SQL} WHERE ${where} ORDER BY a.date DESC, a.time DESC LIMIT ? OFFSET ?`).all(...p, pg.limit, pg.offset), total, pg));
}));
app.get('/api/doctor/patient/:id', doctor, wrap((req, res) => {
  if (!isId(req.params.id)) return bad(res, 'Not allowed', 403);
  if (!db.prepare('SELECT 1 FROM appointments WHERE doctor_id=? AND patient_id=?').get(myDoc(req).id, req.params.id)) return bad(res, 'Not allowed', 403);
  res.json(db.prepare('SELECT u.name,u.phone,p.birth_date,p.gender,p.chronic_diseases,p.allergies FROM users u JOIN patient_profiles p ON p.user_id=u.id WHERE u.id=?').get(req.params.id));
}));
app.get('/api/doctor/appointments/:id', doctor, wrap((req, res) => {
  if (!isId(req.params.id)) return bad(res, 'Not found', 404);
  const a = db.prepare('SELECT patient_id FROM appointments WHERE id=? AND doctor_id=?').get(req.params.id, myDoc(req).id);
  if (!a) return bad(res, 'Not found', 404);
  res.json({ ...db.prepare(APPT_SQL + ' WHERE a.id=?').get(req.params.id), patient_id: a.patient_id,
    profile: db.prepare('SELECT birth_date,gender,chronic_diseases,allergies FROM patient_profiles WHERE user_id=?').get(a.patient_id) });
}));
app.put('/api/doctor/appointments/:id/visit', doctor, wrap((req, res) => {
  if (!isId(req.params.id)) return bad(res, 'Appointment not found', 404);
  const { diagnosis, prescription } = req.body;
  if (!str(diagnosis, 2000) || !opt(prescription, 2000)) return bad(res, 'Diagnosis is required (max 2000 chars)');
  const a = db.prepare('SELECT * FROM appointments WHERE id=? AND doctor_id=?').get(req.params.id, myDoc(req).id);
  if (!a) return bad(res, 'Appointment not found', 404);
  if (a.status === 'cancelled') return bad(res, 'A cancelled appointment cannot be completed', 400);
  if (process.env.STRICT_VISITS && a.date > today()) return bad(res, 'This visit is in the future', 400); // optional: set STRICT_VISITS=1 to enforce
  db.prepare("UPDATE appointments SET diagnosis=?, prescription=?, status='completed' WHERE id=? AND status<>'cancelled'").run(diagnosis.trim(), clean(prescription), a.id);
  res.json({ ok: true });
}));
app.get('/api/doctor/schedule', doctor, wrap((req, res) => {
  const id = myDoc(req).id;
  res.json({ schedule: db.prepare('SELECT * FROM schedules WHERE doctor_id=? ORDER BY weekday,start_time').all(id), time_off: db.prepare('SELECT * FROM time_off WHERE doctor_id=? AND date>=? ORDER BY date').all(id, today()) });
}));
app.post('/api/doctor/schedule', doctor, wrap((req, res) => {
  const { weekday, start_time, end_time, slot_minutes } = req.body;
  const sm = slot_minutes == null || slot_minutes === '' ? 30 : Number(slot_minutes);
  const wd = Number(weekday);
  if (!Number.isInteger(wd) || wd < 0 || wd > 6 || !isTime(start_time) || !isTime(end_time) || start_time >= end_time || !Number.isInteger(sm) || sm < 10 || sm > 120) return bad(res, 'Invalid schedule');
  const id = myDoc(req).id;
  const out = db.tx(() => {
    if (db.prepare('SELECT 1 FROM schedules WHERE doctor_id=? AND weekday=? AND start_time<? AND end_time>?').get(id, wd, end_time, start_time)) return false;
    db.prepare('INSERT INTO schedules(doctor_id,weekday,start_time,end_time,slot_minutes) VALUES(?,?,?,?,?)').run(id, wd, start_time, end_time, sm);
    return true;
  });
  if (!out) return bad(res, 'Overlaps an existing block on that day', 409);
  res.json({ ok: true });
}));
app.delete('/api/doctor/schedule/:id', doctor, wrap((req, res) => {
  if (!isId(req.params.id)) return bad(res, 'Not found', 404);
  const d = myDoc(req).id;
  const s = db.prepare('SELECT * FROM schedules WHERE id=? AND doctor_id=?').get(req.params.id, d);
  if (!s) return res.json({ ok: true });
  // do not remove working hours that still have confirmed upcoming bookings
  const clash = db.prepare("SELECT 1 FROM appointments WHERE doctor_id=? AND status='confirmed' AND date>=? AND CAST(strftime('%w',date) AS INTEGER)=? AND time>=? AND time<? LIMIT 1").get(d, today(), s.weekday, s.start_time, s.end_time);
  if (clash) return bad(res, 'There are confirmed bookings in these hours. Ask admin to cancel them first.', 409);
  db.prepare('DELETE FROM schedules WHERE id=?').run(s.id);
  res.json({ ok: true });
}));
app.post('/api/doctor/time-off', doctor, wrap((req, res) => {
  const { date, reason } = req.body;
  if (!isDate(date) || date < today() || !opt(reason, 200)) return bad(res, 'Pick a valid future date');
  const id = myDoc(req).id;
  const out = db.tx(() => {
    if (db.prepare("SELECT 1 FROM appointments WHERE doctor_id=? AND date=? AND status='confirmed'").get(id, date)) return 1;
    if (db.prepare('SELECT 1 FROM time_off WHERE doctor_id=? AND date=?').get(id, date)) return 2;
    db.prepare('INSERT INTO time_off(doctor_id,date,reason) VALUES(?,?,?)').run(id, date, clean(reason));
    return 0;
  });
  if (out === 1) return bad(res, 'You have confirmed appointments on that day. Ask admin to cancel them first.', 409);
  if (out === 2) return bad(res, 'That day is already marked as a day off', 409);
  res.json({ ok: true });
}));
app.delete('/api/doctor/time-off/:id', doctor, wrap((req, res) => { if (isId(req.params.id)) db.prepare('DELETE FROM time_off WHERE id=? AND doctor_id=?').run(req.params.id, myDoc(req).id); res.json({ ok: true }); }));

// ---------- Admin ----------
const admin = requireRole('admin');
app.get('/api/admin/doctors', admin, wrap((_q, res) => res.json(db.prepare(`SELECT ${DOC_COLS}, d.active, u.email ${DOC_FROM} ORDER BY u.name`).all())));
app.post('/api/admin/doctors', admin, wrap(async (req, res) => {
  const { name, email, password, specialty_id, clinic_id, bio, fee } = req.body;
  if (!str(name, 100) || !isEmail(email) || !str(password, 100) || password.length < 8 || !isId(specialty_id) || !isId(clinic_id) || !opt(bio, 1000) || !(Number(fee || 0) >= 0 && Number(fee || 0) <= 100000)) return bad(res, 'Name, email, password (8+), specialty and clinic are required');
  if (!db.prepare('SELECT 1 FROM specialties WHERE id=?').get(specialty_id) || !db.prepare('SELECT 1 FROM clinics WHERE id=?').get(clinic_id)) return bad(res, 'Unknown specialty or clinic');
  const mail = email.toLowerCase();
  if (db.prepare('SELECT 1 FROM users WHERE email=?').get(mail)) return bad(res, 'Email already used', 409);
  const pw = await hash(password);
  try {
    db.tx(() => { // account + doctor record together, never one without the other
      const u = db.prepare("INSERT INTO users(name,email,password_hash,role) VALUES(?,?,?,'doctor')").run(name.trim(), mail, pw);
      db.prepare('INSERT INTO doctors(user_id,specialty_id,clinic_id,bio,fee) VALUES(?,?,?,?,?)').run(u.lastInsertRowid, specialty_id, clinic_id, clean(bio), Math.round(Number(fee) || 0));
    });
  } catch (e) { if (isUnique(e)) return bad(res, 'Email already used', 409); throw e; }
  res.json({ ok: true });
}));
app.put('/api/admin/doctors/:id', admin, wrap((req, res) => {
  const { specialty_id, clinic_id, bio, fee, active } = req.body;
  if (!isId(req.params.id) || !isId(specialty_id) || !isId(clinic_id) || !opt(bio, 1000) || !(Number(fee) >= 0 && Number(fee) <= 100000)) return bad(res, 'Invalid data');
  if (!db.prepare('SELECT 1 FROM specialties WHERE id=?').get(specialty_id) || !db.prepare('SELECT 1 FROM clinics WHERE id=?').get(clinic_id)) return bad(res, 'Unknown specialty or clinic');
  const r = db.prepare('UPDATE doctors SET specialty_id=?, clinic_id=?, bio=?, fee=?, active=? WHERE id=?').run(specialty_id, clinic_id, clean(bio), Math.round(Number(fee) || 0), active ? 1 : 0, req.params.id);
  if (!r.changes) return bad(res, 'Doctor not found', 404);
  res.json({ ok: true });
}));
app.post('/api/admin/specialties', admin, wrap((req, res) => {
  if (!str(req.body.name, 80)) return bad(res, 'Name required');
  try { db.prepare('INSERT INTO specialties(name) VALUES(?)').run(req.body.name.trim()); res.json({ ok: true }); } catch (e) { if (isUnique(e)) return bad(res, 'Already exists', 409); throw e; }
}));
app.delete('/api/admin/specialties/:id', admin, wrap((req, res) => {
  if (!isId(req.params.id)) return bad(res, 'Not found', 404);
  if (db.prepare('SELECT 1 FROM doctors WHERE specialty_id=?').get(req.params.id)) return bad(res, 'Specialty is used by doctors', 409);
  db.prepare('DELETE FROM specialties WHERE id=?').run(req.params.id); res.json({ ok: true });
}));
app.post('/api/admin/clinics', admin, wrap((req, res) => {
  const { name, area, address } = req.body;
  if (!str(name, 100) || !str(area, 60) || !opt(address, 200)) return bad(res, 'Name and area required');
  db.prepare('INSERT INTO clinics(name,area,address) VALUES(?,?,?)').run(name.trim(), area.trim(), clean(address)); res.json({ ok: true });
}));
app.delete('/api/admin/clinics/:id', admin, wrap((req, res) => {
  if (!isId(req.params.id)) return bad(res, 'Not found', 404);
  if (db.prepare('SELECT 1 FROM doctors WHERE clinic_id=?').get(req.params.id)) return bad(res, 'Clinic is used by doctors', 409);
  db.prepare('DELETE FROM clinics WHERE id=?').run(req.params.id); res.json({ ok: true });
}));
app.get('/api/admin/appointments', admin, wrap((req, res) => {
  const pg = paging(req, 15); const st = STATUSES.includes(req.query.status) ? req.query.status : null;
  const where = st ? ' WHERE a.status=?' : ''; const p = st ? [st] : [];
  const total = db.prepare(`SELECT COUNT(*) n FROM appointments a${where}`).get(...p).n;
  res.json(paged(db.prepare(`${APPT_SQL}${where} ORDER BY a.date DESC, a.time DESC LIMIT ? OFFSET ?`).all(...p, pg.limit, pg.offset), total, pg));
}));
app.get('/api/admin/reports', admin, wrap((_q, res) => {
  const one = sql => db.prepare(sql).get();
  res.json({
    totals: one("SELECT COUNT(*) total, COALESCE(SUM(status='confirmed'),0) confirmed, COALESCE(SUM(status='completed'),0) completed, COALESCE(SUM(status='cancelled'),0) cancelled FROM appointments"),
    patients: one("SELECT COUNT(*) n FROM users WHERE role='patient'").n,
    doctors: one('SELECT COUNT(*) n FROM doctors').n,
    per_day: db.prepare("SELECT date, COUNT(*) n FROM appointments WHERE status<>'cancelled' GROUP BY date ORDER BY date DESC LIMIT 14").all().reverse(),
    top_specialties: db.prepare("SELECT s.name, COUNT(*) n FROM appointments a JOIN doctors d ON d.id=a.doctor_id JOIN specialties s ON s.id=d.specialty_id WHERE a.status<>'cancelled' GROUP BY s.id ORDER BY n DESC LIMIT 8").all(),
    top_doctors: db.prepare("SELECT u.name, COUNT(*) n FROM appointments a JOIN doctors d ON d.id=a.doctor_id JOIN users u ON u.id=d.user_id WHERE a.status<>'cancelled' GROUP BY d.id ORDER BY n DESC LIMIT 5").all(),
  });
}));

app.use('/api', (_q, res) => res.status(404).json({ error: 'Not found' }));
app.use((err, _req, res, _next) => { console.error('Unhandled:', err.message); res.status(500).json({ error: 'Something went wrong. Please try again.' }); });

// In production, refuse to start with the demo accounts and their well-known passwords.
async function productionGuard() {
  if (process.env.NODE_ENV !== 'production') return;
  for (const [email, pw] of [['admin@hospital.com', 'admin12345'], ['ahmed@hospital.com', 'doctor12345'], ['patient@hospital.com', 'patient12345']]) {
    const u = db.prepare('SELECT password_hash FROM users WHERE email=?').get(email);
    if (u && await verify(pw, u.password_hash)) { console.error(`Refusing to start in production: ${email} still has the demo password. Change it or delete the demo accounts.`); process.exit(1); }
  }
}
const PORT = process.env.PORT || 3000;
if (require.main === module) productionGuard().then(() => app.listen(PORT, () => console.log(`Hospital site running at http://localhost:${PORT}`)));
module.exports = app;
