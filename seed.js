// Fills an empty database. Development: demo admin, doctors and patient.
// Production (NODE_ENV=production): only the admin account, and ADMIN_PASSWORD (10+ chars) is required.
const db = require('./db');
const { hash } = require('./auth');
const prod = process.env.NODE_ENV === 'production';

(async () => {
  if (db.prepare('SELECT COUNT(*) n FROM users').get().n) { console.log('Database already has data. Delete hospital.db to reseed.'); return; }
  const adminPw = process.env.ADMIN_PASSWORD || (prod ? '' : 'admin12345');
  if (prod && adminPw.length < 10) { console.error('Production seed needs ADMIN_PASSWORD with at least 10 characters.'); process.exit(1); }
  const hashes = {
    admin: await hash(adminPw),
    doctor: prod ? null : await hash('doctor12345'),
    patient: prod ? null : await hash('patient12345'),
  };
  db.tx(() => { // all or nothing: a failed seed never leaves half-filled tables
    ['Cardiology', 'Dermatology', 'Pediatrics', 'Orthopedics', 'Neurology', 'Dentistry', 'Internal Medicine', 'Ophthalmology']
      .forEach(n => db.prepare('INSERT INTO specialties(name) VALUES(?)').run(n));
    db.prepare("INSERT INTO users(name,email,password_hash,role) VALUES('Hospital Admin','admin@hospital.com',?,'admin')").run(hashes.admin);
    if (prod) return;
    [['Al Shifa Clinic', 'Minya', '12 Corniche St'], ['Nile Medical Center', 'Cairo', '5 Tahrir Sq'], ['Delta Care', 'Alexandria', '30 Port Said St']]
      .forEach(c => db.prepare('INSERT INTO clinics(name,area,address) VALUES(?,?,?)').run(...c));
    const docs = [
      ['Dr. Ahmed Hassan', 'ahmed@hospital.com', 1, 1, 'Consultant cardiologist, 15 years of experience.', 300],
      ['Dr. Mona Saeed', 'mona@hospital.com', 2, 2, 'Skin and hair specialist.', 250],
      ['Dr. Omar Khaled', 'omar@hospital.com', 3, 1, 'Pediatrician focused on newborn care.', 200],
      ['Dr. Sara Nabil', 'sara@hospital.com', 6, 3, 'Dentist: fillings, braces, whitening.', 220],
      ['Dr. Youssef Adel', 'youssef@hospital.com', 4, 2, 'Orthopedic surgeon, sports injuries.', 350],
      ['Dr. Heba Mostafa', 'heba@hospital.com', 7, 1, 'Internal medicine and diabetes.', 180]];
    docs.forEach(([name, email, s, c, bio, fee], i) => {
      const u = db.prepare("INSERT INTO users(name,email,password_hash,role) VALUES(?,?,?,'doctor')").run(name, email, hashes.doctor);
      const d = db.prepare('INSERT INTO doctors(user_id,specialty_id,clinic_id,bio,fee) VALUES(?,?,?,?,?)').run(u.lastInsertRowid, s, c, bio, fee);
      for (const wd of [0, 1, 2, 3, 4, 6].filter((_, k) => (k + i) % 3 !== 0 || k < 2)) // Sun-Thu + Sat
        db.prepare('INSERT INTO schedules(doctor_id,weekday,start_time,end_time,slot_minutes) VALUES(?,?,?,?,?)').run(d.lastInsertRowid, wd, '09:00', '14:00', 30);
    });
    const p = db.prepare("INSERT INTO users(name,email,phone,password_hash,role) VALUES('Test Patient','patient@hospital.com','01000000000',?,'patient')").run(hashes.patient);
    db.prepare("INSERT INTO patient_profiles(user_id,gender,chronic_diseases,allergies) VALUES(?,'male','None','Penicillin')").run(p.lastInsertRowid);
  });
  console.log(prod ? 'Seeded production admin: admin@hospital.com (password from ADMIN_PASSWORD).' : `Seeded. Accounts: admin@hospital.com/${adminPw}, ahmed@hospital.com/doctor12345, patient@hospital.com/patient12345`);
})();
