// Run with: npm test   (uses an in-memory database, your real hospital.db is never touched)
process.env.DB_FILE = ':memory:';
process.env.LOGIN_LIMIT = '1000';
const test = require('node:test');
const assert = require('node:assert/strict');
const db = require('../db');
const { hash } = require('../auth');
const { today, addDays } = require('../slots');
const app = require('../server');

let base, server;
const api = async (method, path, token, body) => {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body && !['GET', 'HEAD'].includes(method) ? JSON.stringify(body) : undefined });
  let json = null; try { json = await r.json(); } catch {}
  return { status: r.status, body: json, headers: r.headers };
};
const S = {}; // shared state across tests
const futureDay = n => addDays(today(), n);
const nextDate = (n) => futureDay(n);

test.before(async () => {
  server = app.listen(0); await new Promise(r => server.once('listening', r));
  base = 'http://localhost:' + server.address().port;
  db.prepare("INSERT INTO users(name,email,password_hash,role) VALUES('Admin','admin@test.com',?,'admin')").run(await hash('adminpass123'));
});
test.after(() => server.close());

const login = async (email, password) => (await api('POST', '/api/login', null, { email, password })).body?.token;

test('register: valid, duplicate, weak password, bad email', async () => {
  const r = await api('POST', '/api/register', null, { name: 'Pat One', email: 'P1@test.com', password: 'password1' });
  assert.equal(r.status, 200); assert.equal(r.body.user.role, 'patient'); S.p1 = r.body.token;
  assert.equal(db.prepare('SELECT COUNT(*) n FROM patient_profiles').get().n, 1, 'profile created together with the user');
  assert.equal((await api('POST', '/api/register', null, { name: 'x', email: 'p1@test.com', password: 'password1' })).status, 409, 'duplicate email (case-insensitive)');
  assert.equal((await api('POST', '/api/register', null, { name: 'x', email: 'a@b.co', password: 'short' })).status, 400);
  assert.equal((await api('POST', '/api/register', null, { name: 'x', email: 'not-an-email', password: 'password1' })).status, 400);
  assert.equal((await api('POST', '/api/register', null, { name: '', email: 'q@b.co', password: 'password1' })).status, 400);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM users WHERE role='patient'").get().n, 1, 'failed signups leave nothing behind');
  const r2 = await api('POST', '/api/register', null, { name: 'Pat Two', email: 'p2@test.com', password: 'password2' });
  S.p2 = r2.body.token;
});

test('login, wrong password, logout invalidates token, non-string input', async () => {
  assert.ok(await login('p1@test.com', 'password1'));
  assert.equal((await api('POST', '/api/login', null, { email: 'p1@test.com', password: 'nope' })).status, 401);
  assert.equal((await api('POST', '/api/login', null, { email: 'ghost@test.com', password: 'nope' })).status, 401);
  assert.equal((await api('POST', '/api/login', null, { email: { $ne: 1 }, password: { $ne: 1 } })).status, 401);
  const t = await login('p1@test.com', 'password1');
  assert.equal((await api('GET', '/api/me', t)).body.email, 'p1@test.com');
  await api('POST', '/api/logout', t);
  assert.equal((await api('GET', '/api/me', t)).status, 401);
  assert.equal((await api('GET', '/api/me', 'garbage')).status, 401);
});

test('session tokens are stored hashed and expire after 7 days', async () => {
  const t = await login('p1@test.com', 'password1');
  assert.equal(db.prepare('SELECT COUNT(*) n FROM sessions WHERE token=?').get(t).n, 0, 'raw token is not in the DB');
  db.prepare("UPDATE sessions SET created_at=datetime('now','-8 days') WHERE token=?").run(require('crypto').createHash('sha256').update(t).digest('hex'));
  assert.equal((await api('GET', '/api/me', t)).status, 401, 'expired session rejected');
});

test('admin sets up specialty, clinic, doctor; doctor sets schedule', async () => {
  S.admin = await login('admin@test.com', 'adminpass123'); assert.ok(S.admin);
  assert.equal((await api('POST', '/api/admin/specialties', S.admin, { name: 'Cardiology' })).status, 200);
  assert.equal((await api('POST', '/api/admin/specialties', S.admin, { name: 'Cardiology' })).status, 409, 'duplicate specialty');
  assert.equal((await api('POST', '/api/admin/clinics', S.admin, { name: 'Main Clinic', area: 'Minya' })).status, 200);
  assert.equal((await api('POST', '/api/admin/clinics', S.admin, { name: '', area: 'x' })).status, 400);
  const spec = (await api('GET', '/api/specialties')).body[0].id, clinic = (await api('GET', '/api/clinics')).body[0].id;
  const body = { name: 'Dr. Test', email: 'doc@test.com', password: 'doctorpass1', specialty_id: spec, clinic_id: clinic, fee: 100, bio: 'bio' };
  assert.equal((await api('POST', '/api/admin/doctors', S.admin, { ...body, specialty_id: 999 })).status, 400, 'unknown specialty');
  assert.equal(db.prepare("SELECT COUNT(*) n FROM users WHERE role='doctor'").get().n, 0, 'failed doctor creation leaves no orphan account');
  assert.equal((await api('POST', '/api/admin/doctors', S.admin, body)).status, 200);
  assert.equal((await api('POST', '/api/admin/doctors', S.admin, body)).status, 409, 'duplicate doctor email');
  S.d1 = await login('doc@test.com', 'doctorpass1');
  S.doctorId = (await api('GET', '/api/admin/doctors', S.admin)).body[0].id;
  for (let wd = 0; wd < 7; wd++) assert.equal((await api('POST', '/api/doctor/schedule', S.d1, { weekday: wd, start_time: '08:00', end_time: '12:00', slot_minutes: 30 })).status, 200);
  assert.equal((await api('POST', '/api/doctor/schedule', S.d1, { weekday: 1, start_time: '09:00', end_time: '10:00' })).status, 409, 'overlap');
  assert.equal((await api('POST', '/api/doctor/schedule', S.d1, { weekday: 9, start_time: '09:00', end_time: '10:00' })).status, 400);
  assert.equal((await api('POST', '/api/doctor/schedule', S.d1, { weekday: 1, start_time: '10:00', end_time: '09:00' })).status, 400);
});

test('role protection: patient/doctor/anonymous cannot use other roles\' routes', async () => {
  for (const [m, p] of [['GET', '/api/admin/reports'], ['GET', '/api/admin/doctors'], ['GET', '/api/admin/appointments'], ['POST', '/api/admin/specialties']]) {
    assert.equal((await api(m, p, S.p1, {})).status, 403, `patient ${p}`);
    assert.equal((await api(m, p, S.d1, {})).status, 403, `doctor ${p}`);
    assert.equal((await api(m, p, null, {})).status, 401, `anonymous ${p}`);
  }
  assert.equal((await api('GET', '/api/doctor/today', S.p1)).status, 403);
  assert.equal((await api('GET', '/api/my/appointments', S.d1)).status, 403);
  assert.equal((await api('POST', '/api/appointments', S.d1, {})).status, 403);
});

test('search doctors: by name, specialty, area, no match, wildcard text, pagination', async () => {
  const all = (await api('GET', '/api/doctors')).body;
  assert.equal(all.total, 1); assert.equal(all.items[0].name, 'Dr. Test'); assert.equal(all.items[0].review_count, 0);
  assert.equal((await api('GET', '/api/doctors?q=test')).body.total, 1);
  assert.equal((await api('GET', '/api/doctors?q=zzz')).body.total, 0);
  assert.equal((await api('GET', '/api/doctors?q=%25')).body.total, 0, '% is treated as plain text, not a wildcard');
  assert.equal((await api('GET', '/api/doctors?area=Minya')).body.total, 1);
  assert.equal((await api('GET', '/api/doctors?area=Cairo')).body.total, 0);
  assert.equal((await api('GET', `/api/doctors?specialty=${all.items[0].specialty_id}`)).body.total, 1);
  assert.equal((await api('GET', '/api/doctors?specialty=abc')).status, 400);
  assert.equal((await api('GET', '/api/doctors?q=' + 'a'.repeat(200))).status, 400);
  assert.equal((await api('GET', "/api/doctors?q=' OR 1=1 --")).body.total, 0, 'SQL injection text is just text');
  const p = (await api('GET', '/api/doctors?limit=1&page=2')).body; assert.equal(p.items.length, 0); assert.equal(p.pages, 1);
});

test('available slots: working hours only, bad dates, past, too far ahead, day off', async () => {
  const d = futureDay(3);
  const s = (await api('GET', `/api/doctors/${S.doctorId}/slots?date=${d}`)).body;
  assert.deepEqual(s.map(x => x.time), ['08:00', '08:30', '09:00', '09:30', '10:00', '10:30', '11:00', '11:30']);
  assert.ok(s.every(x => x.free));
  assert.deepEqual((await api('GET', `/api/doctors/${S.doctorId}/slots?date=2026-02-30`)).body, [], 'impossible date');
  assert.deepEqual((await api('GET', `/api/doctors/${S.doctorId}/slots?date=garbage`)).body, []);
  assert.deepEqual((await api('GET', `/api/doctors/${S.doctorId}/slots?date=${futureDay(-2)}`)).body, [], 'past day');
  assert.deepEqual((await api('GET', `/api/doctors/${S.doctorId}/slots?date=${futureDay(200)}`)).body, [], 'more than 90 days ahead');
  const off = futureDay(5);
  assert.equal((await api('POST', '/api/doctor/time-off', S.d1, { date: off, reason: 'trip' })).status, 200);
  assert.equal((await api('POST', '/api/doctor/time-off', S.d1, { date: off })).status, 409, 'same day off twice');
  assert.deepEqual((await api('GET', `/api/doctors/${S.doctorId}/slots?date=${off}`)).body, [], 'day off has no slots');
  assert.equal((await api('POST', '/api/doctor/time-off', S.d1, { date: futureDay(-1) })).status, 400);
});

test('booking: success, duplicate, outside hours, past, day off, invalid input', async () => {
  const d = futureDay(3);
  const r = await api('POST', '/api/appointments', S.p1, { doctor_id: S.doctorId, date: d, time: '09:00', reason: 'checkup' });
  assert.equal(r.status, 200); assert.equal(r.body.status, 'confirmed'); S.a1 = r.body.id;
  assert.equal((await api('POST', '/api/appointments', S.p2, { doctor_id: S.doctorId, date: d, time: '09:00' })).status, 409, 'same slot, other patient');
  assert.equal((await api('POST', '/api/appointments', S.p1, { doctor_id: S.doctorId, date: d, time: '09:00' })).status, 409, 'same slot, same patient');
  assert.equal((await api('POST', '/api/appointments', S.p2, { doctor_id: S.doctorId, date: d, time: '15:00' })).status, 400, 'outside working hours');
  assert.equal((await api('POST', '/api/appointments', S.p2, { doctor_id: S.doctorId, date: d, time: '09:15' })).status, 400, 'not on a slot boundary');
  assert.equal((await api('POST', '/api/appointments', S.p2, { doctor_id: S.doctorId, date: futureDay(-1), time: '09:00' })).status, 400, 'past');
  assert.equal((await api('POST', '/api/appointments', S.p2, { doctor_id: S.doctorId, date: futureDay(5), time: '09:00' })).status, 400, 'day off');
  assert.equal((await api('POST', '/api/appointments', S.p2, { doctor_id: S.doctorId, date: '2026-02-30', time: '09:00' })).status, 400);
  assert.equal((await api('POST', '/api/appointments', S.p2, { doctor_id: '1 OR 1=1', date: d, time: '10:00' })).status, 400);
  assert.equal((await api('POST', '/api/appointments', S.p2, { doctor_id: 9999, date: d, time: '10:00' })).status, 400, 'unknown doctor');
  assert.equal((await api('POST', '/api/appointments', null, { doctor_id: S.doctorId, date: d, time: '10:00' })).status, 401);
  const slots = (await api('GET', `/api/doctors/${S.doctorId}/slots?date=${d}`)).body;
  assert.equal(slots.find(x => x.time === '09:00').free, false);
});

test('two patients booking the same slot at the same moment: exactly one wins', async () => {
  const d = futureDay(4);
  const rs = await Promise.all([S.p1, S.p2, S.p1, S.p2].map(t => api('POST', '/api/appointments', t, { doctor_id: S.doctorId, date: d, time: '10:00' })));
  assert.equal(rs.filter(r => r.status === 200).length, 1);
  assert.ok(rs.every(r => r.status === 200 || r.status === 409));
  assert.equal(db.prepare("SELECT COUNT(*) n FROM appointments WHERE date=? AND time='10:00' AND status<>'cancelled'").get(d).n, 1);
});

test('my appointments: upcoming/history views, reminders, pagination, ownership', async () => {
  const up = (await api('GET', '/api/my/appointments?view=upcoming', S.p1)).body;
  assert.ok(up.total >= 1); assert.ok(up.items.every(a => a.status === 'confirmed'));
  assert.equal((await api('GET', '/api/my/appointments?view=history', S.p1)).body.total, 0);
  assert.equal((await api('GET', '/api/my/appointments?limit=1', S.p1)).body.items.length, 1);
  assert.ok(Array.isArray((await api('GET', '/api/my/reminders', S.p1)).body));
  const other = (await api('GET', '/api/my/appointments', S.p2)).body;
  assert.ok(other.items.every(a => a.id !== S.a1), 'patients only see their own bookings');
});

test('reschedule: ok, to taken slot, outside hours, other patient, same slot, invalid', async () => {
  const d = futureDay(3);
  assert.equal((await api('POST', '/api/appointments', S.p2, { doctor_id: S.doctorId, date: d, time: '11:00' })).status, 200);
  assert.equal((await api('PUT', `/api/appointments/${S.a1}/reschedule`, S.p1, { date: d, time: '11:00' })).status, 409, 'to a booked slot');
  assert.equal((await api('PUT', `/api/appointments/${S.a1}/reschedule`, S.p1, { date: d, time: '09:00' })).status, 409, 'to its own current slot');
  assert.equal((await api('PUT', `/api/appointments/${S.a1}/reschedule`, S.p1, { date: d, time: '20:00' })).status, 409, 'outside hours');
  assert.equal((await api('PUT', `/api/appointments/${S.a1}/reschedule`, S.p2, { date: d, time: '08:00' })).status, 404, "someone else's booking");
  assert.equal((await api('PUT', `/api/appointments/${S.a1}/reschedule`, S.p1, { date: 'x', time: '08:00' })).status, 400);
  assert.equal((await api('PUT', `/api/appointments/${S.a1}/reschedule`, S.p1, { date: d, time: '08:30' })).status, 200);
  const slots = (await api('GET', `/api/doctors/${S.doctorId}/slots?date=${d}`)).body;
  assert.equal(slots.find(x => x.time === '09:00').free, true, 'old slot is free again');
  assert.equal(slots.find(x => x.time === '08:30').free, false);
});

test('cancel: only the owner, only once; cancelled slot can be rebooked; cancelled visit cannot be completed', async () => {
  const d = futureDay(6);
  const a = (await api('POST', '/api/appointments', S.p1, { doctor_id: S.doctorId, date: d, time: '09:00' })).body.id;
  assert.equal((await api('POST', `/api/appointments/${a}/cancel`, S.p2)).status, 404, 'not the owner');
  assert.equal((await api('POST', `/api/appointments/${a}/cancel`, S.p1)).status, 200);
  assert.equal((await api('POST', `/api/appointments/${a}/cancel`, S.p1)).status, 404, 'already cancelled');
  assert.equal((await api('PUT', `/api/appointments/${a}/reschedule`, S.p1, { date: d, time: '10:00' })).status, 404, 'cannot reschedule a cancelled booking');
  assert.equal((await api('PUT', `/api/doctor/appointments/${a}/visit`, S.d1, { diagnosis: 'x' })).status, 400, 'cannot complete a cancelled visit');
  assert.equal((await api('POST', '/api/appointments', S.p2, { doctor_id: S.doctorId, date: d, time: '09:00' })).status, 200, 'freed slot can be booked by someone else');
  const adminCancel = (await api('POST', '/api/appointments', S.p1, { doctor_id: S.doctorId, date: d, time: '09:30' })).body.id;
  assert.equal((await api('POST', `/api/appointments/${adminCancel}/cancel`, S.admin)).status, 200, 'admin can cancel any booking');
});

test('time off cannot be set on a day with bookings; schedule cannot be removed while booked', async () => {
  assert.equal((await api('POST', '/api/doctor/time-off', S.d1, { date: futureDay(3) })).status, 409);
  const sched = (await api('GET', '/api/doctor/schedule', S.d1)).body.schedule;
  const wd = new Date(futureDay(3) + 'T00:00:00Z').getUTCDay();
  const blk = sched.find(s => s.weekday === wd);
  assert.equal((await api('DELETE', `/api/doctor/schedule/${blk.id}`, S.d1)).status, 409);
});

test('doctor: today list, ownership, diagnosis + prescription, validation, history paging', async () => {
  const mine = (await api('GET', '/api/doctor/appointments?limit=2', S.d1)).body;
  assert.ok(mine.total >= 3); assert.equal(mine.items.length, 2);
  assert.equal((await api('GET', '/api/doctor/appointments?status=cancelled', S.d1)).body.items.every(a => a.status === 'cancelled'), true);
  assert.equal((await api('GET', '/api/doctor/today', S.d1)).status, 200);
  assert.equal((await api('GET', `/api/doctor/appointments/${S.a1}`, S.d1)).body.patient, 'Pat One');
  // a second doctor must not see or edit the first doctor's patients
  const spec = (await api('GET', '/api/specialties')).body[0].id, clinic = (await api('GET', '/api/clinics')).body[0].id;
  await api('POST', '/api/admin/doctors', S.admin, { name: 'Dr. Other', email: 'doc2@test.com', password: 'doctorpass2', specialty_id: spec, clinic_id: clinic });
  const d2 = await login('doc2@test.com', 'doctorpass2');
  assert.equal((await api('GET', `/api/doctor/appointments/${S.a1}`, d2)).status, 404);
  assert.equal((await api('PUT', `/api/doctor/appointments/${S.a1}/visit`, d2, { diagnosis: 'hack' })).status, 404);
  const pid = db.prepare('SELECT patient_id FROM appointments WHERE id=?').get(S.a1).patient_id;
  assert.equal((await api('GET', `/api/doctor/patient/${pid}`, d2)).status, 403, 'doctor without a booking with this patient');
  assert.equal((await api('GET', `/api/doctor/patient/${pid}`, S.d1)).status, 200);
  assert.equal((await api('PUT', `/api/doctor/appointments/${S.a1}/visit`, S.d1, { diagnosis: '' })).status, 400);
  assert.equal((await api('PUT', `/api/doctor/appointments/${S.a1}/visit`, S.d1, { diagnosis: 'x'.repeat(3000) })).status, 400);
  assert.equal((await api('PUT', `/api/doctor/appointments/${S.a1}/visit`, S.d1, { diagnosis: 'Flu', prescription: 'Rest + fluids' })).status, 200);
  const mineP = (await api('GET', '/api/my/appointments?view=history', S.p1)).body;
  const done = mineP.items.find(a => a.id === S.a1);
  assert.equal(done.diagnosis, 'Flu'); assert.equal(done.prescription, 'Rest + fluids'); assert.equal(done.status, 'completed');
});

test('reviews: only completed visits, only the owner, once, valid rating, shows on doctor', async () => {
  const pending = (await api('POST', '/api/appointments', S.p1, { doctor_id: S.doctorId, date: futureDay(7), time: '09:00' })).body.id;
  assert.equal((await api('POST', `/api/appointments/${pending}/review`, S.p1, { rating: 5 })).status, 400, 'visit not completed');
  assert.equal((await api('POST', `/api/appointments/${S.a1}/review`, S.p2, { rating: 5 })).status, 404, 'not your visit');
  assert.equal((await api('POST', `/api/appointments/${S.a1}/review`, S.p1, { rating: 9 })).status, 400);
  assert.equal((await api('POST', `/api/appointments/${S.a1}/review`, S.p1, { rating: 2.5 })).status, 400);
  assert.equal((await api('POST', `/api/appointments/${S.a1}/review`, S.p1, { rating: 4, comment: 'Good <b>doctor</b>' })).status, 200);
  assert.equal((await api('POST', `/api/appointments/${S.a1}/review`, S.p1, { rating: 5 })).status, 409, 'cannot review twice');
  const doc = (await api('GET', `/api/doctors/${S.doctorId}`)).body;
  assert.equal(doc.rating, 4); assert.equal(doc.review_count, 1); assert.equal(doc.reviews[0].patient, 'Pat One');
  assert.equal((await api('GET', '/api/doctors')).body.items.find(d => d.id === S.doctorId).rating, 4);
});

test('patient profile: update, validation', async () => {
  assert.equal((await api('PUT', '/api/profile', S.p1, { name: 'Pat One', phone: '010', birth_date: '1999-05-05', gender: 'male', chronic_diseases: 'Asthma', allergies: 'None' })).status, 200);
  const p = (await api('GET', '/api/profile', S.p1)).body; assert.equal(p.chronic_diseases, 'Asthma'); assert.equal(p.birth_date, '1999-05-05');
  assert.equal((await api('PUT', '/api/profile', S.p1, { name: 'Pat', birth_date: '2999-01-01' })).status, 400, 'future birth date');
  assert.equal((await api('PUT', '/api/profile', S.p1, { name: 'Pat', birth_date: '1999-02-31' })).status, 400, 'impossible date');
  assert.equal((await api('PUT', '/api/profile', S.p1, { name: '' })).status, 400);
});

test('admin: manage doctors, deactivate hides doctor and blocks booking, specialties/clinics in use, reports, bookings list', async () => {
  const docs = (await api('GET', '/api/admin/doctors', S.admin)).body; assert.equal(docs.length, 2);
  const target = docs.find(d => d.name === 'Dr. Other');
  assert.equal((await api('PUT', `/api/admin/doctors/${target.id}`, S.admin, { specialty_id: target.specialty_id, clinic_id: target.clinic_id, fee: 500, bio: 'new', active: true })).status, 200);
  assert.equal((await api('PUT', `/api/admin/doctors/${target.id}`, S.admin, { specialty_id: 999, clinic_id: target.clinic_id, fee: 5, active: true })).status, 400);
  assert.equal((await api('PUT', '/api/admin/doctors/9999', S.admin, { specialty_id: target.specialty_id, clinic_id: target.clinic_id, fee: 5, active: true })).status, 404);
  const first = docs.find(d => d.id === S.doctorId);
  await api('PUT', `/api/admin/doctors/${S.doctorId}`, S.admin, { specialty_id: first.specialty_id, clinic_id: first.clinic_id, fee: 100, bio: 'b', active: false });
  assert.equal((await api('GET', '/api/doctors')).body.items.some(d => d.id === S.doctorId), false, 'hidden from search');
  assert.equal((await api('POST', '/api/appointments', S.p2, { doctor_id: S.doctorId, date: futureDay(9), time: '09:00' })).status, 400, 'cannot book an inactive doctor');
  await api('PUT', `/api/admin/doctors/${S.doctorId}`, S.admin, { specialty_id: first.specialty_id, clinic_id: first.clinic_id, fee: 100, bio: 'b', active: true });
  assert.equal((await api('DELETE', `/api/admin/specialties/${first.specialty_id}`, S.admin)).status, 409, 'specialty in use');
  assert.equal((await api('DELETE', `/api/admin/clinics/${first.clinic_id}`, S.admin)).status, 409, 'clinic in use');
  const sp = await api('POST', '/api/admin/specialties', S.admin, { name: 'Temp' });
  const tmp = (await api('GET', '/api/specialties')).body.find(s => s.name === 'Temp');
  assert.equal((await api('DELETE', `/api/admin/specialties/${tmp.id}`, S.admin)).status, 200);
  const rep = (await api('GET', '/api/admin/reports', S.admin)).body;
  assert.ok(rep.totals.total >= 5); assert.equal(rep.doctors, 2); assert.equal(rep.patients, 2);
  assert.ok(rep.totals.completed >= 1 && rep.totals.cancelled >= 2); assert.ok(rep.top_specialties.length >= 1 && rep.top_doctors.length >= 1);
  const list = (await api('GET', '/api/admin/appointments?limit=3&page=1', S.admin)).body;
  assert.equal(list.items.length, 3); assert.ok(list.pages >= 2);
  assert.ok((await api('GET', '/api/admin/appointments?status=cancelled', S.admin)).body.items.every(a => a.status === 'cancelled'));
});

test('limit of 5 upcoming bookings per patient', async () => {
  const r = await api('POST', '/api/register', null, { name: 'Pat Three', email: 'p3@test.com', password: 'password3' });
  const out = [];
  for (let i = 0; i < 7; i++) out.push((await api('POST', '/api/appointments', r.body.token, { doctor_id: S.doctorId, date: futureDay(10 + i), time: '09:00' })).status);
  assert.deepEqual(out, [200, 200, 200, 200, 200, 429, 429]);
});

test('security headers, API never cached, static files cached and need no login', async () => {
  const api1 = await api('GET', '/api/specialties');
  assert.equal(api1.headers.get('cache-control'), 'no-store');
  assert.match(api1.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(api1.headers.get('x-content-type-options'), 'nosniff'); assert.equal(api1.headers.get('x-frame-options'), 'DENY');
  assert.equal(api1.headers.get('x-powered-by'), null);
  const js = await fetch(base + '/app.js'); assert.equal(js.status, 200); assert.match(js.headers.get('cache-control'), /max-age=300/); assert.ok(js.headers.get('etag'));
  const html = await fetch(base + '/'); assert.equal(html.headers.get('cache-control'), 'no-cache');
  for (const f of ['/server.js', '/hospital.db', '/db.js', '/package.json', '/../server.js']) assert.equal((await fetch(base + f)).status, 404, f + ' must not be served');
});

test('bad requests: invalid JSON, unknown API route, errors do not leak internals', async () => {
  const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{bad' });
  assert.equal(r.status, 400); assert.deepEqual(await r.json(), { error: 'Invalid request body' });
  assert.equal((await api('GET', '/api/nope')).status, 404);
  const t = await api('GET', '/api/doctors/abc'); assert.equal(t.status, 404);
  const text = JSON.stringify((await api('GET', '/api/doctors/1%27')).body); assert.ok(!/sqlite|SELECT|stack/i.test(text));
});

test('login rate limit: blocks after repeated failures, then still blocks correct password', async () => {
  process.env.LOGIN_LIMIT = '3';
  const email = 'victim@test.com';
  const codes = [];
  for (let i = 0; i < 5; i++) codes.push((await api('POST', '/api/login', null, { email, password: 'wrong' + i })).status);
  assert.deepEqual(codes, [401, 401, 401, 429, 429]);
  const r = await api('POST', '/api/login', null, { email, password: 'whatever' }); assert.ok(r.headers.get('retry-after'));
  process.env.LOGIN_LIMIT = '1000';
  assert.equal((await login('p2@test.com', 'password2')) !== undefined, true, 'other accounts are not affected');
});

test('XSS: scripts in names stay inert text (API returns raw text, page escapes it)', async () => {
  const name = '<img src=x onerror=alert(1)>';
  const r = await api('POST', '/api/register', null, { name, email: 'xss@test.com', password: 'password9' });
  assert.equal(r.status, 200); assert.equal(r.body.user.name, name);
  const fs = require('fs'); const src = fs.readFileSync(__dirname + '/../public/app.js', 'utf8');
  // every ${...} placed into HTML that carries user text goes through esc(); the raw-insert helpers only take numbers/enums
  assert.ok(/const esc = s =>/.test(src)); assert.ok(!/innerHTML\s*=\s*[^;]*\$\{(?:a|d|c|s|r|p|x|t)\.(?:name|patient|doctor|reason|bio|diagnosis|prescription|comment|email|clinic|specialty|area)\}/.test(src), 'no unescaped user field in innerHTML');
});
