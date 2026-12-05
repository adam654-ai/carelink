const express = require('express');
const path = require('path');
const db = require('./db');
const { hash, verify, login, authenticate, requireRole } = require('./auth');
const { slotsFor, today } = require('./slots');

const app = express();
app.use(express.json());
app.use(authenticate);
app.use(express.static(path.join(__dirname, 'public')));
const wrap = fn => (req, res) => { try { fn(req, res); } catch (e) { console.error(e); res.status(500).json({ error: 'Server error' }); } };
const bad = (res, msg, code = 400) => res.status(code).json({ error: msg });
const isEmail = s => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s || '');
const isTime = s => /^([01]\d|2[0-3]):[0-5]\d$/.test(s || '');
const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '');

// ---------- Auth ----------
app.post('/api/register', wrap((req, res) => {
  const { name, email, phone, password } = req.body;
  if (!name || !isEmail(email) || !password || password.length < 6) return bad(res, 'Name, valid email and password (6+ chars) are required');
  if (db.prepare('SELECT 1 FROM users WHERE email=?').get(email.toLowerCase())) return bad(res, 'Email already registered', 409);
  const r = db.prepare("INSERT INTO users(name,email,phone,password_hash,role) VALUES(?,?,?,?,'patient')").run(name, email.toLowerCase(), phone || null, hash(password));
  db.prepare('INSERT INTO patient_profiles(user_id) VALUES(?)').run(r.lastInsertRowid);
  const user = { id: Number(r.lastInsertRowid), name, email: email.toLowerCase(), role: 'patient' };
  res.json({ token: login(user), user });
}));
app.post('/api/login', wrap((req, res) => {
  const { email, password } = req.body;
  const u = db.prepare('SELECT * FROM users WHERE email=?').get((email || '').toLowerCase());
  if (!u || !verify(password || '', u.password_hash)) return bad(res, 'Wrong email or password', 401);
  res.json({ token: login(u), user: { id: u.id, name: u.name, email: u.email, role: u.role } });
}));
app.post('/api/logout', wrap((req, res) => { db.prepare('DELETE FROM sessions WHERE token=?').run((req.headers.authorization || '').replace('Bearer ', '')); res.json({ ok: true }); }));
app.get('/api/me', requireRole('patient', 'doctor', 'admin'), wrap((req, res) => res.json(req.user)));

// ---------- Public: specialties, clinics, doctors ----------
app.get('/api/specialties', wrap((_q, res) => res.json(db.prepare('SELECT * FROM specialties ORDER BY name').all())));
app.get('/api/clinics', wrap((_q, res) => res.json(db.prepare('SELECT * FROM clinics ORDER BY name').all())));
const DOC_SQL = `SELECT d.id, u.name, d.bio, d.fee, s.id specialty_id, s.name specialty, c.id clinic_id, c.name clinic, c.area,
  (SELECT ROUND(AVG(rating),1) FROM reviews r WHERE r.doctor_id=d.id) rating,
  (SELECT COUNT(*) FROM reviews r WHERE r.doctor_id=d.id) review_count
  FROM doctors d JOIN users u ON u.id=d.user_id JOIN specialties s ON s.id=d.specialty_id JOIN clinics c ON c.id=d.clinic_id`;
app.get('/api/doctors', wrap((req, res) => {
  const { q, specialty, area } = req.query;
  let sql = DOC_SQL + ' WHERE d.active=1'; const p = [];
  if (q) { sql += ' AND u.name LIKE ?'; p.push(`%${q}%`); }
  if (specialty) { sql += ' AND s.id=?'; p.push(Number(specialty)); }
  if (area) { sql += ' AND c.area=?'; p.push(area); }
  res.json(db.prepare(sql + ' ORDER BY u.name').all(...p));
}));
app.get('/api/areas', wrap((_q, res) => res.json(db.prepare('SELECT DISTINCT area FROM clinics ORDER BY area').all().map(r => r.area))));
app.get('/api/doctors/:id', wrap((req, res) => {
  const d = db.prepare(DOC_SQL + ' WHERE d.id=?').get(req.params.id);
  if (!d) return bad(res, 'Doctor not found', 404);
  d.reviews = db.prepare('SELECT r.rating,r.comment,r.created_at,u.name patient FROM reviews r JOIN users u ON u.id=r.patient_id WHERE r.doctor_id=? ORDER BY r.id DESC LIMIT 20').all(d.id);
  d.schedule = db.prepare('SELECT weekday,start_time,end_time FROM schedules WHERE doctor_id=? ORDER BY weekday,start_time').all(d.id);
  res.json(d);
}));
app.get('/api/doctors/:id/slots', wrap((req, res) => res.json(slotsFor(Number(req.params.id), req.query.date))));

// ---------- Patient ----------
const patient = requireRole('patient');
app.get('/api/profile', patient, wrap((req, res) => {
  res.json({ ...req.user, ...db.prepare('SELECT birth_date,gender,chronic_diseases,allergies FROM patient_profiles WHERE user_id=?').get(req.user.id) });
}));
app.put('/api/profile', patient, wrap((req, res) => {
  const { name, phone, birth_date, gender, chronic_diseases, allergies } = req.body;
  if (!name) return bad(res, 'Name is required');
  db.prepare('UPDATE users SET name=?, phone=? WHERE id=?').run(name, phone || null, req.user.id);
  db.prepare('UPDATE patient_profiles SET birth_date=?, gender=?, chronic_diseases=?, allergies=? WHERE user_id=?').run(birth_date || null, gender || null, chronic_diseases || null, allergies || null, req.user.id);
  res.json({ ok: true });
}));
const APPT_SQL = `SELECT a.id,a.date,a.time,a.status,a.reason,a.diagnosis,a.prescription,
  d.id doctor_id, du.name doctor, s.name specialty, c.name clinic, pu.name patient, pu.phone patient_phone,
  (SELECT rating FROM reviews r WHERE r.appointment_id=a.id) rating
  FROM appointments a JOIN doctors d ON d.id=a.doctor_id JOIN users du ON du.id=d.user_id
  JOIN specialties s ON s.id=d.specialty_id JOIN clinics c ON c.id=d.clinic_id JOIN users pu ON pu.id=a.patient_id`;
app.get('/api/my/appointments', patient, wrap((req, res) => {
  res.json(db.prepare(APPT_SQL + ' WHERE a.patient_id=? ORDER BY a.date DESC, a.time DESC').all(req.user.id));
}));
app.get('/api/my/reminders', patient, wrap((req, res) => {
  const t = today(); const tomorrow = new Date(Date.now() + 864e5).toISOString().slice(0, 10);
  res.json(db.prepare(APPT_SQL + " WHERE a.patient_id=? AND a.status='confirmed' AND a.date BETWEEN ? AND ? ORDER BY a.date,a.time").all(req.user.id, t, tomorrow));
}));
app.post('/api/appointments', patient, wrap((req, res) => {
  const { doctor_id, date, time, reason } = req.body;
  if (!isDate(date) || !isTime(time)) return bad(res, 'Invalid date or time');
  const slot = slotsFor(Number(doctor_id), date).find(s => s.time === time);
  if (!slot) return bad(res, 'This time is not available');
  if (!slot.free) return bad(res, 'This slot was just taken, pick another', 409);
  if (db.prepare("SELECT 1 FROM appointments WHERE patient_id=? AND date=? AND time=? AND status='confirmed'").get(req.user.id, date, time)) return bad(res, 'You already have an appointment at this time', 409);
  try {
    const r = db.prepare('INSERT INTO appointments(patient_id,doctor_id,date,time,reason) VALUES(?,?,?,?,?)').run(req.user.id, doctor_id, date, time, reason || null);
    res.json(db.prepare(APPT_SQL + ' WHERE a.id=?').get(r.lastInsertRowid));
  } catch (e) { bad(res, 'This slot was just taken, pick another', 409); }
}));
app.put('/api/appointments/:id/reschedule', patient, wrap((req, res) => {
  const a = db.prepare("SELECT * FROM appointments WHERE id=? AND patient_id=? AND status='confirmed'").get(req.params.id, req.user.id);
  if (!a) return bad(res, 'Appointment not found', 404);
  const { date, time } = req.body;
  const slot = isDate(date) && isTime(time) ? slotsFor(a.doctor_id, date).find(s => s.time === time) : null;
  if (!slot || !slot.free) return bad(res, 'This time is not available', 409);
  try { db.prepare('UPDATE appointments SET date=?, time=? WHERE id=?').run(date, time, a.id); res.json({ ok: true }); }
  catch (e) { bad(res, 'This slot was just taken', 409); }
}));
app.post('/api/appointments/:id/cancel', requireRole('patient', 'admin'), wrap((req, res) => {
  const a = db.prepare("SELECT * FROM appointments WHERE id=? AND status='confirmed'").get(req.params.id);
  if (!a || (req.user.role === 'patient' && a.patient_id !== req.user.id)) return bad(res, 'Appointment not found', 404);
  db.prepare("UPDATE appointments SET status='cancelled' WHERE id=?").run(a.id);
  res.json({ ok: true });
}));
app.post('/api/appointments/:id/review', patient, wrap((req, res) => {
  const a = db.prepare("SELECT * FROM appointments WHERE id=? AND patient_id=? AND status='completed'").get(req.params.id, req.user.id);
  if (!a) return bad(res, 'You can only review a completed visit', 400);
  const rating = Number(req.body.rating);
  if (!(rating >= 1 && rating <= 5)) return bad(res, 'Rating must be 1 to 5');
  if (db.prepare('SELECT 1 FROM reviews WHERE appointment_id=?').get(a.id)) return bad(res, 'Already reviewed', 409);
  db.prepare('INSERT INTO reviews(appointment_id,doctor_id,patient_id,rating,comment) VALUES(?,?,?,?,?)').run(a.id, a.doctor_id, req.user.id, rating, req.body.comment || null);
  res.json({ ok: true });
}));

// ---------- Doctor ----------
const doctor = requireRole('doctor');
const myDoc = req => db.prepare('SELECT id FROM doctors WHERE user_id=?').get(req.user.id);
app.get('/api/doctor/today', doctor, wrap((req, res) => {
  res.json(db.prepare(APPT_SQL + " WHERE a.doctor_id=? AND a.date=? AND a.status<>'cancelled' ORDER BY a.time").all(myDoc(req).id, today()));
}));
app.get('/api/doctor/appointments', doctor, wrap((req, res) => {
  res.json(db.prepare(APPT_SQL + ' WHERE a.doctor_id=? ORDER BY a.date DESC, a.time DESC LIMIT 200').all(myDoc(req).id));
}));
app.get('/api/doctor/patient/:id', doctor, wrap((req, res) => {
  const d = myDoc(req);
  if (!db.prepare('SELECT 1 FROM appointments WHERE doctor_id=? AND patient_id=?').get(d.id, req.params.id)) return bad(res, 'Not allowed', 403);
  res.json(db.prepare('SELECT u.name,u.phone,p.birth_date,p.gender,p.chronic_diseases,p.allergies FROM users u JOIN patient_profiles p ON p.user_id=u.id WHERE u.id=?').get(req.params.id));
}));
app.get('/api/doctor/appointments/:id', doctor, wrap((req, res) => {
  const a = db.prepare('SELECT patient_id FROM appointments WHERE id=? AND doctor_id=?').get(req.params.id, myDoc(req).id);
  if (!a) return bad(res, 'Not found', 404);
  res.json({ ...db.prepare(APPT_SQL + ' WHERE a.id=?').get(req.params.id), patient_id: a.patient_id,
    profile: db.prepare('SELECT birth_date,gender,chronic_diseases,allergies FROM patient_profiles WHERE user_id=?').get(a.patient_id) });
}));
app.put('/api/doctor/appointments/:id/visit', doctor, wrap((req, res) => {
  const { diagnosis, prescription } = req.body;
  if (!diagnosis) return bad(res, 'Diagnosis is required');
  const r = db.prepare("UPDATE appointments SET diagnosis=?, prescription=?, status='completed' WHERE id=? AND doctor_id=? AND status<>'cancelled'").run(diagnosis, prescription || null, req.params.id, myDoc(req).id);
  if (!r.changes) return bad(res, 'Appointment not found', 404);
  res.json({ ok: true });
}));
app.get('/api/doctor/schedule', doctor, wrap((req, res) => {
  const id = myDoc(req).id;
  res.json({ schedule: db.prepare('SELECT * FROM schedules WHERE doctor_id=? ORDER BY weekday,start_time').all(id), time_off: db.prepare('SELECT * FROM time_off WHERE doctor_id=? AND date>=? ORDER BY date').all(id, today()) });
}));
app.post('/api/doctor/schedule', doctor, wrap((req, res) => {
  const { weekday, start_time, end_time, slot_minutes } = req.body;
  const sm = Number(slot_minutes) || 30;
  if (!(weekday >= 0 && weekday <= 6) || !isTime(start_time) || !isTime(end_time) || start_time >= end_time || sm < 10 || sm > 120) return bad(res, 'Invalid schedule');
  const id = myDoc(req).id;
  const overlap = db.prepare('SELECT 1 FROM schedules WHERE doctor_id=? AND weekday=? AND start_time<? AND end_time>?').get(id, weekday, end_time, start_time);
  if (overlap) return bad(res, 'Overlaps an existing block on that day', 409);
  db.prepare('INSERT INTO schedules(doctor_id,weekday,start_time,end_time,slot_minutes) VALUES(?,?,?,?,?)').run(id, weekday, start_time, end_time, sm);
  res.json({ ok: true });
}));
app.delete('/api/doctor/schedule/:id', doctor, wrap((req, res) => { db.prepare('DELETE FROM schedules WHERE id=? AND doctor_id=?').run(req.params.id, myDoc(req).id); res.json({ ok: true }); }));
app.post('/api/doctor/time-off', doctor, wrap((req, res) => {
  const { date, reason } = req.body;
  if (!isDate(date) || date < today()) return bad(res, 'Pick a valid future date');
  const id = myDoc(req).id;
  if (db.prepare("SELECT 1 FROM appointments WHERE doctor_id=? AND date=? AND status='confirmed'").get(id, date)) return bad(res, 'You have confirmed appointments on that day. Ask admin to cancel them first.', 409);
  db.prepare('INSERT INTO time_off(doctor_id,date,reason) VALUES(?,?,?)').run(id, date, reason || null);
  res.json({ ok: true });
}));
app.delete('/api/doctor/time-off/:id', doctor, wrap((req, res) => { db.prepare('DELETE FROM time_off WHERE id=? AND doctor_id=?').run(req.params.id, myDoc(req).id); res.json({ ok: true }); }));

// ---------- Admin ----------
const admin = requireRole('admin');
app.get('/api/admin/doctors', admin, wrap((_q, res) => res.json(db.prepare(DOC_SQL.replace('SELECT d.id,', 'SELECT d.id, d.active, u.email,') + ' ORDER BY u.name').all())));
app.post('/api/admin/doctors', admin, wrap((req, res) => {
  const { name, email, password, specialty_id, clinic_id, bio, fee } = req.body;
  if (!name || !isEmail(email) || !password || password.length < 6 || !specialty_id || !clinic_id) return bad(res, 'Name, email, password (6+), specialty and clinic are required');
  if (db.prepare('SELECT 1 FROM users WHERE email=?').get(email.toLowerCase())) return bad(res, 'Email already used', 409);
  const u = db.prepare("INSERT INTO users(name,email,password_hash,role) VALUES(?,?,?,'doctor')").run(name, email.toLowerCase(), hash(password));
  db.prepare('INSERT INTO doctors(user_id,specialty_id,clinic_id,bio,fee) VALUES(?,?,?,?,?)').run(u.lastInsertRowid, specialty_id, clinic_id, bio || null, Number(fee) || 0);
  res.json({ ok: true });
}));
app.put('/api/admin/doctors/:id', admin, wrap((req, res) => {
  const { specialty_id, clinic_id, bio, fee, active } = req.body;
  db.prepare('UPDATE doctors SET specialty_id=?, clinic_id=?, bio=?, fee=?, active=? WHERE id=?').run(specialty_id, clinic_id, bio || null, Number(fee) || 0, active ? 1 : 0, req.params.id);
  res.json({ ok: true });
}));
app.post('/api/admin/specialties', admin, wrap((req, res) => {
  if (!req.body.name) return bad(res, 'Name required');
  try { db.prepare('INSERT INTO specialties(name) VALUES(?)').run(req.body.name.trim()); res.json({ ok: true }); } catch { bad(res, 'Already exists', 409); }
}));
app.delete('/api/admin/specialties/:id', admin, wrap((req, res) => {
  if (db.prepare('SELECT 1 FROM doctors WHERE specialty_id=?').get(req.params.id)) return bad(res, 'Specialty is used by doctors', 409);
  db.prepare('DELETE FROM specialties WHERE id=?').run(req.params.id); res.json({ ok: true });
}));
app.post('/api/admin/clinics', admin, wrap((req, res) => {
  const { name, area, address } = req.body;
  if (!name || !area) return bad(res, 'Name and area required');
  db.prepare('INSERT INTO clinics(name,area,address) VALUES(?,?,?)').run(name, area, address || null); res.json({ ok: true });
}));
app.delete('/api/admin/clinics/:id', admin, wrap((req, res) => {
  if (db.prepare('SELECT 1 FROM doctors WHERE clinic_id=?').get(req.params.id)) return bad(res, 'Clinic is used by doctors', 409);
  db.prepare('DELETE FROM clinics WHERE id=?').run(req.params.id); res.json({ ok: true });
}));
app.get('/api/admin/appointments', admin, wrap((_q, res) => res.json(db.prepare(APPT_SQL + ' ORDER BY a.date DESC, a.time DESC LIMIT 300').all())));
app.get('/api/admin/reports', admin, wrap((_q, res) => {
  const one = sql => db.prepare(sql).get();
  res.json({
    totals: one("SELECT COUNT(*) total, SUM(status='confirmed') confirmed, SUM(status='completed') completed, SUM(status='cancelled') cancelled FROM appointments"),
    patients: one("SELECT COUNT(*) n FROM users WHERE role='patient'").n,
    doctors: one('SELECT COUNT(*) n FROM doctors').n,
    per_day: db.prepare("SELECT date, COUNT(*) n FROM appointments WHERE status<>'cancelled' GROUP BY date ORDER BY date DESC LIMIT 14").all().reverse(),
    top_specialties: db.prepare("SELECT s.name, COUNT(*) n FROM appointments a JOIN doctors d ON d.id=a.doctor_id JOIN specialties s ON s.id=d.specialty_id WHERE a.status<>'cancelled' GROUP BY s.id ORDER BY n DESC LIMIT 8").all(),
    top_doctors: db.prepare("SELECT u.name, COUNT(*) n FROM appointments a JOIN doctors d ON d.id=a.doctor_id JOIN users u ON u.id=d.user_id WHERE a.status<>'cancelled' GROUP BY d.id ORDER BY n DESC LIMIT 5").all(),
  });
}));

app.use('/api', (_q, res) => res.status(404).json({ error: 'Not found' }));
const PORT = process.env.PORT || 3000;
if (require.main === module) app.listen(PORT, () => console.log(`Hospital site running at http://localhost:${PORT}`));
module.exports = app;
