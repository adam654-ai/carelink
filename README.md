# CareLink: Hospital doctor-booking website

Frontend: HTML/CSS/JavaScript (single page app in `public/`).
Backend: Node.js + Express REST API (`server.js`), SQLite database (`db.js`).

## Run
1. Install Node.js 22.5 or newer.
2. `npm install`
3. `npm run seed` (creates `hospital.db` with demo data)
4. `npm start` then open http://localhost:3000

## Demo accounts
- Admin: admin@hospital.com / admin123
- Doctor: ahmed@hospital.com / doctor123 (also mona@, omar@, sara@, youssef@, heba@ with the same password)
- Patient: patient@hospital.com / patient123 (or sign up)

## Features
Patient: sign up/login, profile (chronic diseases, allergies), search doctors by name/specialty/area, book a free slot, cancel or reschedule, in-app reminder for today/tomorrow, visit history with diagnosis and prescription, rate a doctor after a completed visit.
Doctor: weekly working hours, days off, today's bookings, all visits, write diagnosis and prescription (marks the visit completed).
Admin: manage doctors, specialties and clinics, see and cancel any booking, reports (totals, bookings per day, top specialties, busiest doctors).

## Files
- `server.js` API routes, `auth.js` password hashing + sessions, `slots.js` free-slot logic, `db.js` schema, `seed.js` demo data
- `public/index.html`, `public/app.js`, `public/style.css` the frontend
- Double booking is blocked by a unique index on (doctor, date, time) for non-cancelled appointments.

## Live demo
There is no live demo of the app. It needs the Express and SQLite backend, and GitHub Pages only hosts static files. Run it locally with the steps above. A static case-study page with screenshots is at https://adam654-ai.github.io/carelink/ (served from `docs/`).
