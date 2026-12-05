const db = require('./db');
const toMin = t => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
const toStr = m => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
const today = () => new Date().toISOString().slice(0, 10);
// all slots for a doctor on a date, marked free/taken (past slots and time-off removed)
function slotsFor(doctorId, date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return [];
  if (db.prepare('SELECT 1 FROM time_off WHERE doctor_id=? AND date=?').get(doctorId, date)) return [];
  const weekday = new Date(date + 'T00:00:00Z').getUTCDay();
  const taken = new Set(db.prepare("SELECT time FROM appointments WHERE doctor_id=? AND date=? AND status<>'cancelled'").all(doctorId, date).map(r => r.time));
  const out = [];
  for (const s of db.prepare('SELECT * FROM schedules WHERE doctor_id=? AND weekday=?').all(doctorId, weekday)) {
    for (let m = toMin(s.start_time); m + s.slot_minutes <= toMin(s.end_time); m += s.slot_minutes) {
      out.push({ time: toStr(m), free: !taken.has(toStr(m)) });
    }
  }
  const now = new Date(); const nowDate = now.toISOString().slice(0, 10); const nowMin = now.getUTCHours() * 60 + now.getUTCMinutes();
  return out.filter(x => date > nowDate || (date === nowDate && toMin(x.time) > nowMin)).sort((a, b) => a.time.localeCompare(b.time));
}
module.exports = { slotsFor, today };
