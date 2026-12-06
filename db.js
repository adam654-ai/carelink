const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const db = new DatabaseSync(process.env.DB_FILE || path.join(__dirname, 'hospital.db'));
// WAL lets readers and a writer work at the same time; busy_timeout makes a second process wait instead of failing.
db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
db.exec(`
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE NOT NULL,
  phone TEXT, password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('patient','doctor','admin')));
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS patient_profiles(user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, birth_date TEXT, gender TEXT, chronic_diseases TEXT, allergies TEXT);
CREATE TABLE IF NOT EXISTS specialties(id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL);
CREATE TABLE IF NOT EXISTS clinics(id INTEGER PRIMARY KEY, name TEXT NOT NULL, area TEXT NOT NULL, address TEXT);
CREATE TABLE IF NOT EXISTS doctors(
  id INTEGER PRIMARY KEY, user_id INTEGER UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  specialty_id INTEGER NOT NULL REFERENCES specialties(id), clinic_id INTEGER NOT NULL REFERENCES clinics(id),
  bio TEXT, fee INTEGER DEFAULT 0, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS schedules(
  id INTEGER PRIMARY KEY, doctor_id INTEGER NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
  weekday INTEGER NOT NULL CHECK(weekday BETWEEN 0 AND 6), start_time TEXT NOT NULL, end_time TEXT NOT NULL,
  slot_minutes INTEGER NOT NULL DEFAULT 30);
CREATE TABLE IF NOT EXISTS time_off(id INTEGER PRIMARY KEY, doctor_id INTEGER NOT NULL REFERENCES doctors(id) ON DELETE CASCADE, date TEXT NOT NULL, reason TEXT);
CREATE TABLE IF NOT EXISTS appointments(
  id INTEGER PRIMARY KEY, patient_id INTEGER NOT NULL REFERENCES users(id), doctor_id INTEGER NOT NULL REFERENCES doctors(id),
  date TEXT NOT NULL, time TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'confirmed' CHECK(status IN ('confirmed','cancelled','completed')),
  reason TEXT, diagnosis TEXT, prescription TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS reviews(id INTEGER PRIMARY KEY, appointment_id INTEGER UNIQUE NOT NULL REFERENCES appointments(id), doctor_id INTEGER NOT NULL REFERENCES doctors(id), patient_id INTEGER NOT NULL, rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 5), comment TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
-- login/signup attempts live in the DB (not in memory) so the limit holds across restarts and several processes
CREATE TABLE IF NOT EXISTS rate_hits(key TEXT NOT NULL, ts INTEGER NOT NULL);

-- The rule that makes double booking impossible, even with two requests at the same moment.
CREATE UNIQUE INDEX IF NOT EXISTS uq_slot ON appointments(doctor_id,date,time) WHERE status<>'cancelled';
-- Indexes for the queries the site runs all the time (every one uses IF NOT EXISTS, so existing data is untouched).
CREATE INDEX IF NOT EXISTS ix_appt_patient ON appointments(patient_id, date, time);
CREATE INDEX IF NOT EXISTS ix_appt_doctor ON appointments(doctor_id, date, time);
CREATE INDEX IF NOT EXISTS ix_appt_date ON appointments(date, status);
CREATE INDEX IF NOT EXISTS ix_reviews_doctor ON reviews(doctor_id);
CREATE INDEX IF NOT EXISTS ix_schedules_doctor ON schedules(doctor_id, weekday);
CREATE INDEX IF NOT EXISTS ix_timeoff_doctor ON time_off(doctor_id, date);
CREATE INDEX IF NOT EXISTS ix_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS ix_sessions_created ON sessions(created_at);
CREATE INDEX IF NOT EXISTS ix_doctors_spec ON doctors(specialty_id, active);
CREATE INDEX IF NOT EXISTS ix_doctors_clinic ON doctors(clinic_id);
CREATE INDEX IF NOT EXISTS ix_rate_key ON rate_hits(key, ts);
`);

// Run several statements as one unit: all succeed or none are saved.
// BEGIN IMMEDIATE takes the write lock first, so two processes cannot interleave a check-then-insert.
function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; }
}
db.tx = tx;
module.exports = db;
