const db = require('./db');
const toMin = t => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const toStr = m => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
const TZ = process.env.CLINIC_TZ || 'Africa/Cairo';
// current date/time in the clinic's timezone (slot times are local clinic times)
function nowLocal() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date()).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute) };
}
const today = () => nowLocal().date;
// a real calendar date like 2026-12-31 (rejects 2026-02-30, 2026-13-01 and so on)
const isDate = d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && new Date(d + 'T00:00:00Z').toISOString().slice(0, 10) === d;
const isTime = t => typeof t === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
// is this clinic-local date+time already over?
const isPast = (date, time) => { const n = nowLocal(); return date < n.date || (date === n.date && toMin(time) <= n.minutes); };
const addDays = (date, n) => new Date(new Date(date + 'T00:00:00Z').getTime() + n * 864e5).toISOString().slice(0, 10);
const MAX_DAYS_AHEAD = 90;
// all slots for a doctor on a date, marked free/taken (past slots and time-off removed)
function slotsFor(doctorId, date) {
  if (!isDate(date)) return [];
  if (date > addDays(today(), MAX_DAYS_AHEAD)) return [];
  if (!db.prepare('SELECT 1 FROM doctors WHERE id=? AND active=1').get(doctorId)) return [];
  if (db.prepare('SELECT 1 FROM time_off WHERE doctor_id=? AND date=?').get(doctorId, date)) return [];
  const weekday = new Date(date + 'T00:00:00Z').getUTCDay();
  const taken = new Set(db.prepare("SELECT time FROM appointments WHERE doctor_id=? AND date=? AND status<>'cancelled'").all(doctorId, date).map(r => r.time));
  const out = [];
  for (const s of db.prepare('SELECT * FROM schedules WHERE doctor_id=? AND weekday=?').all(doctorId, weekday)) {
    for (let m = toMin(s.start_time); m + s.slot_minutes <= toMin(s.end_time); m += s.slot_minutes) {
      out.push({ time: toStr(m), free: !taken.has(toStr(m)) });
    }
  }
  const { date: nowDate, minutes: nowMin } = nowLocal();
  return out.filter(x => date > nowDate || (date === nowDate && toMin(x.time) > nowMin)).sort((a, b) => a.time.localeCompare(b.time));
}
module.exports = { slotsFor, today, addDays, isDate, isTime, isPast, toMin };
