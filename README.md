# CareLink: Hospital doctor-booking website

Frontend: HTML/CSS/JavaScript (single page app in `public/`).
Backend: Node.js + Express REST API (`server.js`), SQLite database (`db.js`).

## Run
1. Install Node.js 22.5 or newer.
2. `npm install`
3. `npm run seed` (creates `hospital.db` with demo data)
4. `npm start` then open http://localhost:3000

## Demo accounts
- Admin: admin@hospital.com / admin12345
- Doctor: ahmed@hospital.com / doctor12345 (also mona@, omar@, sara@, youssef@, heba@ with the same password)
- Patient: patient@hospital.com / patient12345 (or sign up)

## Features
Patient: sign up/login, profile (chronic diseases, allergies), search doctors by name/specialty/area, book a free slot, cancel or reschedule, in-app reminder for today/tomorrow, visit history with diagnosis and prescription, rate a doctor after a completed visit.
Doctor: weekly working hours, days off, today's bookings, all visits, write diagnosis and prescription (marks the visit completed).
Admin: manage doctors, specialties and clinics, see and cancel any booking, reports (totals, bookings per day, top specialties, busiest doctors).

## Files
- `server.js` API routes, `auth.js` password hashing + sessions, `slots.js` free-slot logic, `db.js` schema, `seed.js` demo data
- `public/index.html`, `public/app.js`, `public/style.css` the frontend
- Double booking is blocked by a unique index on (doctor, date, time) for non-cancelled appointments.

## Tests
`npm test` runs 22 automated API tests (node:test, in-memory database): register/login, roles, search, slots, booking (including two people booking the same slot at once), reschedule, cancel, ownership, reviews, admin, rate limit, headers, XSS.

## Security notes
- Passwords: scrypt (async, off the main thread) with a random salt per user, 8+ characters. Session tokens are random 256-bit values, stored hashed in the DB, expire after 7 days.
- Login is limited to 10 failures per 10 minutes per IP+email (and an IP-wide limit), sign-up to 10 per hour. The limiter is stored in the DB, so it survives restarts.
- Every API route checks the user's role; patients/doctors only touch their own appointments. All SQL uses prepared statements. All text shown in the page is HTML-escaped. CSP and other security headers are set.
- Inputs are validated. Max 5 upcoming bookings per patient, bookings up to 90 days ahead. Slot times use the clinic timezone (default Africa/Cairo, change with CLINIC_TZ).
- Lists (doctors, appointments) are paginated: responses look like {items, total, page, pages}.

## Options (environment variables)
- `PORT`, `DB_FILE`, `CLINIC_TZ`
- `NODE_ENV=production`: the server refuses to start while demo passwords exist. Seed with `ADMIN_PASSWORD=<10+ chars> NODE_ENV=production npm run seed` (creates only the admin).
- `TRUST_PROXY=1` behind a reverse proxy, `LOGIN_LIMIT`, `REGISTER_LIMIT`
- `STRICT_VISITS=1`: doctors can only complete visits whose time has passed (off by default so demos work).

## NOT ready for real medical data
This is a student project. Before real patients: HTTPS, httpOnly cookies instead of localStorage tokens, backups and encryption at rest, audit logs, legal compliance (medical privacy law/GDPR), stronger password policy + 2FA + password reset, per-account lockout, a server database instead of SQLite, email/SMS reminders.

## Live demo
There is no live demo of the app. It needs the Express and SQLite backend, and GitHub Pages only hosts static files. Run it locally with the steps above. A static case-study page with screenshots is at https://adam654-ai.github.io/carelink/ (served from `docs/`).
