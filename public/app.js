'use strict';
const $ = s => document.querySelector(s), app = $('#app');
let user = JSON.parse(localStorage.getItem('user') || 'null');
const token = () => localStorage.getItem('token');
// Every piece of text that comes from the server goes through esc() before it is put into HTML.
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const todayISO = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
const addDays = (d, n) => new Date(new Date(d + 'T00:00:00Z').getTime() + n * 864e5).toISOString().slice(0, 10);

async function api(path, method = 'GET', body) {
  let r;
  try { r = await fetch('/api' + path, { method, headers: { 'content-type': 'application/json', ...(token() ? { authorization: 'Bearer ' + token() } : {}) }, body: body ? JSON.stringify(body) : undefined }); }
  catch { throw new Error('Cannot reach the server. Check your connection.'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    if (r.status === 401 && token()) { setUser(null, null); toast('Your session expired. Please log in again.', true); location.hash = '#/login'; throw new Error('Session expired'); }
    throw new Error(j.error || 'Request failed');
  }
  return j;
}
let toastTimer;
function toast(msg, err) { const t = $('#toast'); t.textContent = msg; t.className = 'show' + (err ? ' err' : ''); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.className = '', 3500); }
function setUser(u, t) { user = u; if (u) { localStorage.setItem('user', JSON.stringify(u)); localStorage.setItem('token', t); } else { localStorage.removeItem('user'); localStorage.removeItem('token'); } renderNav(); }

// act(): runs a handler, shows errors as a message, and disables the clicked/submitted button while it runs (no double submits)
const act = fn => async (e, ...rest) => {
  const btn = e && (e.submitter || (e.currentTarget && e.currentTarget.tagName === 'BUTTON' ? e.currentTarget : null));
  if (btn) { if (btn.disabled || btn.getAttribute('aria-busy') === 'true') return; btn.dataset.was = btn.disabled ? '1' : ''; btn.disabled = true; btn.setAttribute('aria-busy', 'true'); }
  try { await fn(e, ...rest); }
  catch (err) { if (err.message !== 'Session expired') toast(err.message, true); }
  finally { if (btn && btn.isConnected) { btn.disabled = false; btn.removeAttribute('aria-busy'); } }
};
const form = f => Object.fromEntries(new FormData(f));
const initials = n => String(n).replace('Dr. ', '').split(' ').map(x => x[0]).slice(0, 2).join('');
const stars = r => r ? `<span class="stars" aria-label="${Number(r)} out of 5">${'★'.repeat(Math.round(r))}${'☆'.repeat(5 - Math.round(r))}</span> ${Number(r)}` : '<span class="mut">No ratings yet</span>';
const badge = s => `<span class="badge ${esc(s)}">${esc(s)}</span>`;
const loading = (msg = 'Loading…') => { app.innerHTML = `<p class="mut" role="status"><span class="spinner" aria-hidden="true"></span>${msg}</p>`; };
const empty = (msg, extra = '') => `<div class="empty">${msg}${extra}</div>`;
// table that turns into stacked cards on phones (data-label comes from the header names)
const tbl = (heads, rows, none) => rows.length ? `<table class="stack"><tr>${heads.map(h => `<th scope="col">${h}</th>`).join('')}</tr>${rows.map(r => `<tr>${r.map((c, i) => `<td data-label="${esc(heads[i])}">${c}</td>`).join('')}</tr>`).join('')}</table>` : empty(none);
const pager = (p, id) => p.pages > 1 ? `<div class="pager" id="${id}"><button class="ghost sm" data-go="${p.page - 1}" ${p.page <= 1 ? 'disabled' : ''}>Previous</button><span>Page ${p.page} of ${p.pages} (${p.total} total)</span><button class="ghost sm" data-go="${p.page + 1}" ${p.page >= p.pages ? 'disabled' : ''}>Next</button></div>` : '';
const bindPager = (id, fn) => document.querySelectorAll('#' + id + ' [data-go]').forEach(b => b.onclick = act(() => fn(Number(b.dataset.go))));
// give every <label> a link to the field right after it (screen readers + click-to-focus)
let uid = 0;
function linkLabels() {
  app.querySelectorAll('label:not([for])').forEach(l => {
    const f = l.nextElementSibling && l.nextElementSibling.matches('input,select,textarea') ? l.nextElementSibling : null;
    if (f) { if (!f.id) f.id = 'f' + (++uid); l.htmlFor = f.id; }
  });
}
const confirmed = msg => window.confirm(msg);

function renderNav() {
  const cur = location.hash.slice(2);
  const l = (h, t) => `<a href="#/${h}" ${cur === h ? 'class="on" aria-current="page"' : ''}>${t}</a>`;
  let h = l('', 'Home') + l('doctors', 'Find a doctor');
  if (!user) h += l('login', 'Log in') + `<a class="btn" href="#/register">Sign up</a>`;
  else {
    if (user.role === 'patient') h += l('my', 'My appointments') + l('profile', 'My profile');
    if (user.role === 'doctor') h += l('doctor', 'Today') + l('doctor/history', 'All visits') + l('doctor/schedule', 'Schedule');
    if (user.role === 'admin') h += l('admin', 'Reports') + l('admin/doctors', 'Doctors') + l('admin/setup', 'Specialties & clinics') + l('admin/appointments', 'Bookings');
    h += `<span class="who">${esc(user.name)} (${esc(user.role)})</span><button class="ghost sm" id="logout">Log out</button>`;
  }
  $('#nav').innerHTML = h;
  const lo = $('#logout'); if (lo) lo.onclick = async () => { try { await api('/logout', 'POST'); } catch {} setUser(null, null); location.hash = '#/'; toast('Logged out'); };
}

// ---------- router ----------
const routes = [];
const route = (re, fn, roles) => routes.push({ re, fn, roles });
async function router() {
  renderNav();
  const h = location.hash.slice(1) || '/';
  for (const r of routes) {
    const m = h.match(r.re);
    if (!m) continue;
    if (r.roles && (!user || !r.roles.includes(user.role))) { if (!user) toast('Please log in first', true); location.hash = user ? '#/' : '#/login'; return; }
    loading();
    try { await r.fn(...m.slice(1)); } catch (e) { if (e.message !== 'Session expired') app.innerHTML = `<div class="card" role="alert">${esc(e.message)}</div>`; }
    linkLabels(); document.title = (app.querySelector('h1') ? app.querySelector('h1').textContent + ' · ' : '') + 'CareLink'; app.focus({ preventScroll: true }); window.scrollTo(0, 0);
    return;
  }
  app.innerHTML = empty('Page not found.', ' <a href="#/">Go home</a>');
}
window.addEventListener('hashchange', router);

route(/^\/$/, async () => {
  const sp = await api('/specialties');
  app.innerHTML = `<div class="hero"><h1>Book a doctor in a minute</h1><p>Search by specialty, name or area, pick a free time and you are done.</p>
  <a class="btn" style="background:#fff;color:var(--pd)" href="#/doctors">Find a doctor</a></div>
  <h2>Browse by specialty</h2><div class="row">${sp.map(s => `<a class="card" style="margin:0" href="#/doctors?specialty=${Number(s.id)}">${esc(s.name)}</a>`).join('') || '<p class="mut">No specialties yet.</p>'}</div>`;
});

route(/^\/login$/, () => {
  app.innerHTML = `<div class="card auth"><h1 style="font-size:1.5rem">Log in</h1><form id="f"><label>Email</label><input name="email" type="email" autocomplete="username" maxlength="150" required>
  <label>Password</label><input name="password" type="password" autocomplete="current-password" maxlength="100" required><br><br><button style="width:100%">Log in</button></form>
  <p class="mut">No account? <a href="#/register">Sign up</a></p></div>`;
  $('#f').onsubmit = act(async e => { e.preventDefault(); const r = await api('/login', 'POST', form(e.target)); setUser(r.user, r.token); location.hash = { patient: '#/doctors', doctor: '#/doctor', admin: '#/admin' }[r.user.role]; });
});
route(/^\/register$/, () => {
  app.innerHTML = `<div class="card auth"><h1 style="font-size:1.5rem">Create patient account</h1><form id="f"><label>Full name</label><input name="name" maxlength="100" autocomplete="name" required>
  <label>Email</label><input name="email" type="email" maxlength="150" autocomplete="email" required><label>Phone (optional)</label><input name="phone" type="tel" maxlength="30" autocomplete="tel">
  <label>Password (8+ characters)</label><input name="password" type="password" minlength="8" maxlength="100" autocomplete="new-password" required><br><br><button style="width:100%">Sign up</button></form></div>`;
  $('#f').onsubmit = act(async e => { e.preventDefault(); const r = await api('/register', 'POST', form(e.target)); setUser(r.user, r.token); toast('Welcome!'); location.hash = '#/profile'; });
});

route(/^\/doctors(?:\?(.*))?$/, async qs => {
  const params = new URLSearchParams(qs || '');
  const [sp, areas] = await Promise.all([api('/specialties'), api('/areas')]);
  app.innerHTML = `<h1>Find a doctor</h1><div class="filters" role="search"><div><label>Doctor name</label><input id="q" placeholder="Search by doctor name" maxlength="100" value="${esc(params.get('q') || '')}"></div>
  <div><label>Specialty</label><select id="sp"><option value="">All specialties</option>${sp.map(s => `<option value="${Number(s.id)}" ${params.get('specialty') == s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></div>
  <div><label>Area</label><select id="ar"><option value="">All areas</option>${areas.map(a => `<option ${params.get('area') === a ? 'selected' : ''}>${esc(a)}</option>`).join('')}</select></div></div>
  <div id="list" aria-live="polite"></div><div id="pg"></div>`;
  let timer, page = 1, seq = 0;
  const load = act(async () => {
    const my = ++seq; const p = new URLSearchParams({ page }); if ($('#q').value.trim()) p.set('q', $('#q').value.trim()); if ($('#sp').value) p.set('specialty', $('#sp').value); if ($('#ar').value) p.set('area', $('#ar').value);
    $('#list').setAttribute('aria-busy', 'true');
    const r = await api('/doctors?' + p);
    if (my !== seq) return; // an older search finished late: ignore it
    $('#list').removeAttribute('aria-busy');
    $('#list').innerHTML = r.items.length ? `<div class="grid">${r.items.map(d => `<div class="card"><div class="row"><div class="avatar" aria-hidden="true">${esc(initials(d.name))}</div><div><b>${esc(d.name)}</b><br><span class="mut">${esc(d.specialty)}</span></div></div>
    <p class="mut">${esc(d.clinic)}, ${esc(d.area)}<br>Fee: ${Number(d.fee)} EGP<br>${stars(d.rating)} ${d.review_count ? `(${Number(d.review_count)})` : ''}</p><a class="btn" href="#/doctor-view/${Number(d.id)}">View and book</a></div>`).join('')}</div>` : empty('No doctors match your search. Try fewer filters.');
    $('#pg').innerHTML = pager(r, 'dp'); bindPager('dp', n => { page = n; return load().then(() => window.scrollTo(0, 0)); });
  });
  $('#q').oninput = () => { page = 1; clearTimeout(timer); timer = setTimeout(load, 250); };
  $('#sp').onchange = () => { page = 1; load(); }; $('#ar').onchange = () => { page = 1; load(); }; await load();
});

route(/^\/doctor-view\/(\d+)$/, async id => {
  const d = await api('/doctors/' + id);
  app.innerHTML = `<div class="card"><div class="row"><div class="avatar" aria-hidden="true">${esc(initials(d.name))}</div><div><h1 style="font-size:1.4rem">${esc(d.name)}</h1><span class="mut">${esc(d.specialty)} · ${esc(d.clinic)}, ${esc(d.area)}</span></div></div>
  <p>${esc(d.bio)}</p><p>Fee: <b>${Number(d.fee)} EGP</b> · ${stars(d.rating)}</p>
  <p class="mut">Works: ${[...new Set(d.schedule.map(s => DAYS[s.weekday]))].join(', ') || 'no schedule yet'}</p></div>
  <div class="card"><h2 style="margin-top:0">Book an appointment</h2><label>Date</label><input type="date" id="date" min="${todayISO()}" max="${addDays(todayISO(), 90)}" value="${todayISO()}" style="max-width:220px">
  <div class="slots" id="slots" role="group" aria-label="Available times" aria-live="polite"></div><label>Reason for visit (optional)</label><textarea id="reason" rows="2" maxlength="500"></textarea><br><button id="book" disabled>Confirm booking</button></div>
  <h2>Patient reviews</h2>${d.reviews.length ? d.reviews.map(r => `<div class="card"><span class="stars" aria-label="${Number(r.rating)} out of 5">${'★'.repeat(Number(r.rating))}</span> <b>${esc(r.patient)}</b><br>${esc(r.comment)}</div>`).join('') : empty('No reviews yet.')}`;
  let sel = null, seq = 0;
  const load = act(async () => {
    sel = null; $('#book').disabled = true; const my = ++seq;
    const date = $('#date').value;
    if (!date) { $('#slots').innerHTML = '<span class="mut">Pick a date.</span>'; return; }
    $('#slots').innerHTML = '<span class="mut"><span class="spinner" aria-hidden="true"></span>Loading times…</span>';
    const s = await api(`/doctors/${id}/slots?date=${encodeURIComponent(date)}`);
    if (my !== seq) return;
    $('#slots').innerHTML = s.length ? s.map(x => `<button class="slot" aria-pressed="false" data-t="${esc(x.time)}" ${x.free ? '' : 'disabled aria-label="' + esc(x.time) + ' (taken)"'}>${esc(x.time)}</button>`).join('') : '<span class="mut">No available times on this day. Try another date.</span>';
    document.querySelectorAll('.slot').forEach(b => b.onclick = () => { document.querySelectorAll('.slot').forEach(x => x.setAttribute('aria-pressed', 'false')); b.setAttribute('aria-pressed', 'true'); sel = b.dataset.t; $('#book').disabled = false; });
  });
  $('#date').onchange = load; await load();
  $('#book').onclick = act(async () => {
    if (!user) { toast('Please log in first', true); location.hash = '#/login'; return; }
    if (user.role !== 'patient') { toast('Only patients can book', true); return; }
    if (!sel) { toast('Pick a time first', true); return; }
    try { await api('/appointments', 'POST', { doctor_id: Number(id), date: $('#date').value, time: sel, reason: $('#reason').value }); }
    catch (e) { if (/taken|available/.test(e.message)) load(); throw e; } // refresh the times if someone else got the slot
    toast('Appointment confirmed'); location.hash = '#/my';
  });
});

route(/^\/profile$/, async () => {
  const p = await api('/profile');
  app.innerHTML = `<h1>My profile</h1><form id="f" class="card"><label>Full name</label><input name="name" value="${esc(p.name)}" maxlength="100" required><label>Phone</label><input name="phone" type="tel" value="${esc(p.phone)}" maxlength="30">
  <label>Birth date</label><input type="date" name="birth_date" max="${todayISO()}" value="${esc(p.birth_date)}"><label>Gender</label><select name="gender"><option value="">-</option><option ${p.gender === 'male' ? 'selected' : ''}>male</option><option ${p.gender === 'female' ? 'selected' : ''}>female</option></select>
  <label>Chronic diseases</label><textarea name="chronic_diseases" rows="2" maxlength="1000">${esc(p.chronic_diseases)}</textarea><label>Allergies</label><textarea name="allergies" rows="2" maxlength="1000">${esc(p.allergies)}</textarea><br><button>Save</button></form>`;
  $('#f').onsubmit = act(async e => { e.preventDefault(); await api('/profile', 'PUT', form(e.target)); user.name = form(e.target).name; setUser(user, token()); toast('Saved'); });
}, ['patient']);

route(/^\/my$/, async () => {
  const rem = await api('/my/reminders');
  let view = 'upcoming', page = 1;
  app.innerHTML = `<h1>My appointments</h1>${rem.map(a => `<div class="alert" role="status">Reminder: ${a.date === todayISO() ? 'today' : 'tomorrow'} at ${esc(a.time)} with ${esc(a.doctor)} (${esc(a.clinic)}).</div>`).join('')}
  <div class="tabs" role="tablist"><button role="tab" id="t-upcoming" aria-selected="true">Upcoming</button><button role="tab" id="t-history" aria-selected="false">History</button></div><div id="list" role="tabpanel" aria-live="polite"></div><div id="pg"></div>`;
  const draw = act(async () => {
    $('#list').setAttribute('aria-busy', 'true');
    const r = await api(`/my/appointments?view=${view}&page=${page}`); $('#list').removeAttribute('aria-busy');
    if (r.items.length === 0 && page > 1) { page = r.pages; return draw(); }
    $('#list').innerHTML = view === 'upcoming'
      ? (r.items.map(a => `<div class="card"><div class="row spread"><div><b>${esc(a.doctor)}</b> · ${esc(a.specialty)}<br><span class="mut">${esc(a.date)} at ${esc(a.time)} · ${esc(a.clinic)}</span></div>
        <div class="row">${badge(a.status)}<button class="ghost sm" data-r="${Number(a.id)}" data-d="${Number(a.doctor_id)}">Reschedule</button><button class="danger sm" data-c="${Number(a.id)}">Cancel</button></div></div><div id="rs${Number(a.id)}"></div></div>`).join('') || empty('Nothing booked yet.', ' <a href="#/doctors">Find a doctor</a>'))
      : (r.items.map(a => `<div class="card"><div class="row spread"><div><b>${esc(a.doctor)}</b> · ${esc(a.specialty)}<br><span class="mut">${esc(a.date)} at ${esc(a.time)}</span></div>${badge(a.status)}</div>
        ${a.diagnosis ? `<p><b>Diagnosis:</b> ${esc(a.diagnosis)}<br><b>Prescription:</b> ${esc(a.prescription) || '-'}</p>` : ''}
        ${a.status === 'completed' ? (a.rating ? `<div>${stars(a.rating)}</div>` : `<form data-rev="${Number(a.id)}" class="row"><label style="margin:0">Rating</label><select name="rating" style="width:90px"><option>5</option><option>4</option><option>3</option><option>2</option><option>1</option></select><input name="comment" placeholder="Comment (optional)" maxlength="500" aria-label="Comment" style="flex:1;min-width:160px"><button class="sm">Rate doctor</button></form>`) : ''}</div>`).join('') || empty('No past visits yet.'));
    $('#pg').innerHTML = pager(r, 'mp'); bindPager('mp', n => { page = n; return draw(); });
    linkLabels();
    document.querySelectorAll('[data-c]').forEach(b => b.onclick = act(async () => { if (!confirmed('Cancel this appointment?')) return; await api(`/appointments/${b.dataset.c}/cancel`, 'POST'); toast('Appointment cancelled'); draw(); }));
    document.querySelectorAll('[data-rev]').forEach(f => f.onsubmit = act(async e => { e.preventDefault(); await api(`/appointments/${f.dataset.rev}/review`, 'POST', form(f)); toast('Thanks for your review'); draw(); }));
    document.querySelectorAll('[data-r]').forEach(b => b.onclick = () => {
      const box = $('#rs' + b.dataset.r); let sel = null, seq = 0;
      box.innerHTML = `<hr><label>New date</label><input type="date" min="${todayISO()}" max="${addDays(todayISO(), 90)}" value="${todayISO()}" style="max-width:200px"><div class="slots"></div><br><button class="sm" disabled>Move appointment</button>`; linkLabels();
      const [di, sl, go] = [box.querySelector('input'), box.querySelector('.slots'), box.querySelector('button')];
      const load = act(async () => { sel = null; go.disabled = true; const my = ++seq; const s = await api(`/doctors/${b.dataset.d}/slots?date=${encodeURIComponent(di.value)}`); if (my !== seq) return;
        sl.innerHTML = s.map(x => `<button class="slot" aria-pressed="false" ${x.free ? '' : 'disabled'}>${esc(x.time)}</button>`).join('') || '<span class="mut">No times that day</span>';
        sl.querySelectorAll('.slot').forEach(x => x.onclick = () => { sl.querySelectorAll('.slot').forEach(y => y.setAttribute('aria-pressed', 'false')); x.setAttribute('aria-pressed', 'true'); sel = x.textContent; go.disabled = false; }); });
      di.onchange = load; load();
      go.onclick = act(async () => { await api(`/appointments/${b.dataset.r}/reschedule`, 'PUT', { date: di.value, time: sel }); toast('Appointment moved'); draw(); });
    });
  });
  const tab = v => { view = v; page = 1; $('#t-upcoming').setAttribute('aria-selected', v === 'upcoming'); $('#t-history').setAttribute('aria-selected', v === 'history'); draw(); };
  $('#t-upcoming').onclick = () => tab('upcoming'); $('#t-history').onclick = () => tab('history'); await draw();
}, ['patient']);

// ---------- doctor ----------
const apptTable = (list, withAction) => tbl(['Date', 'Time', 'Patient', 'Reason', 'Status', ''], list.map(a => [esc(a.date), esc(a.time), esc(a.patient), esc(a.reason) || '<span class="mut">-</span>', badge(a.status), withAction ? `<a href="#/doctor/visit/${Number(a.id)}">${a.status === 'completed' ? 'View' : 'Open'}</a>` : '']), 'No appointments here.');
route(/^\/doctor$/, async () => { const l = await api('/doctor/today'); app.innerHTML = `<h1>Today's appointments</h1><p class="mut">${todayISO()}</p>` + apptTable(l, true); }, ['doctor']);
route(/^\/doctor\/history$/, async () => {
  let page = 1, status = '';
  app.innerHTML = `<h1>All visits</h1><div class="row"><label style="margin:0">Show</label><select id="st" style="max-width:200px"><option value="">All</option><option value="confirmed">Confirmed</option><option value="completed">Completed</option><option value="cancelled">Cancelled</option></select></div><br><div id="list" aria-live="polite"></div><div id="pg"></div>`;
  const draw = act(async () => { const r = await api(`/doctor/appointments?page=${page}${status ? '&status=' + status : ''}`); $('#list').innerHTML = apptTable(r.items, true); $('#pg').innerHTML = pager(r, 'hp'); bindPager('hp', n => { page = n; return draw(); }); });
  $('#st').onchange = e => { status = e.target.value; page = 1; draw(); }; await draw();
}, ['doctor']);
route(/^\/doctor\/visit\/(\d+)$/, async id => {
  const a = await api('/doctor/appointments/' + id), p = a.profile || {};
  app.innerHTML = `<h1>Visit: ${esc(a.patient)}</h1><div class="card"><p>${esc(a.date)} at ${esc(a.time)} ${badge(a.status)}</p><p><b>Reason:</b> ${esc(a.reason) || '-'}</p>
  <p><b>Phone:</b> ${esc(a.patient_phone) || '-'} · <b>Gender:</b> ${esc(p.gender) || '-'} · <b>Birth date:</b> ${esc(p.birth_date) || '-'}</p>
  <p><b>Chronic diseases:</b> ${esc(p.chronic_diseases) || '-'}<br><b>Allergies:</b> ${esc(p.allergies) || '-'}</p></div>
  ${a.status === 'cancelled' ? empty('This appointment was cancelled.') : `<form id="f" class="card"><label>Diagnosis</label><textarea name="diagnosis" rows="3" maxlength="2000" required>${esc(a.diagnosis)}</textarea>
  <label>Prescription</label><textarea name="prescription" rows="4" maxlength="2000">${esc(a.prescription)}</textarea><br><button>Save and mark completed</button></form>`}`;
  const f = $('#f'); if (f) f.onsubmit = act(async e => { e.preventDefault(); await api(`/doctor/appointments/${id}/visit`, 'PUT', form(f)); toast('Visit saved'); location.hash = '#/doctor'; });
}, ['doctor']);
route(/^\/doctor\/schedule$/, async () => {
  const { schedule, time_off } = await api('/doctor/schedule');
  app.innerHTML = `<h1>My schedule</h1><div class="card"><h2 style="margin-top:0">Weekly working hours</h2>${schedule.map(s => `<div class="row spread" style="margin-bottom:6px"><span>${DAYS[s.weekday]} ${esc(s.start_time)} to ${esc(s.end_time)} (${Number(s.slot_minutes)} min slots)</span><button class="danger sm" data-ds="${Number(s.id)}" aria-label="Remove ${DAYS[s.weekday]} ${esc(s.start_time)}">Remove</button></div>`).join('') || '<p class="mut">No hours yet. Add your first block below.</p>'}
  <form id="sf" class="row" style="margin-top:12px;align-items:flex-end"><div><label>Day</label><select name="weekday" style="width:140px">${DAYS.map((d, i) => `<option value="${i}">${d}</option>`).join('')}</select></div><div><label>From</label><input type="time" name="start_time" value="09:00" style="width:130px" required></div><div><label>To</label><input type="time" name="end_time" value="14:00" style="width:130px" required></div><div><label>Slot (min)</label><input type="number" name="slot_minutes" value="30" min="10" max="120" style="width:100px" required></div><button>Add</button></form></div>
  <div class="card"><h2 style="margin-top:0">Days off</h2>${time_off.map(t => `<div class="row spread" style="margin-bottom:6px"><span>${esc(t.date)} ${esc(t.reason)}</span><button class="danger sm" data-dt="${Number(t.id)}" aria-label="Remove day off ${esc(t.date)}">Remove</button></div>`).join('') || '<p class="mut">None.</p>'}
  <form id="tf" class="row" style="margin-top:12px;align-items:flex-end"><div><label>Date</label><input type="date" name="date" min="${todayISO()}" style="width:170px" required></div><div style="flex:1;min-width:160px"><label>Reason (optional)</label><input name="reason" maxlength="200"></div><button>Add day off</button></form></div>`;
  $('#sf').onsubmit = act(async e => { e.preventDefault(); const v = form(e.target); v.weekday = Number(v.weekday); v.slot_minutes = Number(v.slot_minutes); await api('/doctor/schedule', 'POST', v); toast('Hours added'); router(); });
  $('#tf').onsubmit = act(async e => { e.preventDefault(); await api('/doctor/time-off', 'POST', form(e.target)); toast('Day off added'); router(); });
  document.querySelectorAll('[data-ds]').forEach(b => b.onclick = act(async () => { await api('/doctor/schedule/' + b.dataset.ds, 'DELETE'); router(); }));
  document.querySelectorAll('[data-dt]').forEach(b => b.onclick = act(async () => { await api('/doctor/time-off/' + b.dataset.dt, 'DELETE'); router(); }));
}, ['doctor']);

// ---------- admin ----------
route(/^\/admin$/, async () => {
  const r = await api('/admin/reports'), max = a => Math.max(1, ...a.map(x => x.n));
  const bars = (arr, key) => arr.map(x => `<div class="barrow"><span>${esc(x[key])}</span><div><div class="bar" style="width:${Number(x.n) / max(arr) * 100}%"></div></div><b>${Number(x.n)}</b></div>`).join('') || '<p class="mut">No data yet.</p>';
  const st = (n, l) => `<div class="card stat"><b>${Number(n) || 0}</b>${l}</div>`;
  app.innerHTML = `<h1>Reports</h1><div class="grid">${st(r.totals.total, 'Bookings')}${st(r.totals.confirmed, 'Confirmed')}${st(r.totals.completed, 'Completed')}${st(r.totals.cancelled, 'Cancelled')}${st(r.patients, 'Patients')}${st(r.doctors, 'Doctors')}</div>
  <div class="grid"><div class="card"><h2 style="margin-top:0;font-size:1.1rem">Most requested specialties</h2>${bars(r.top_specialties, 'name')}</div><div class="card"><h2 style="margin-top:0;font-size:1.1rem">Busiest doctors</h2>${bars(r.top_doctors, 'name')}</div></div>
  <div class="card"><h2 style="margin-top:0;font-size:1.1rem">Bookings per day (last 14 days with data)</h2>${bars(r.per_day, 'date')}</div>`;
}, ['admin']);
route(/^\/admin\/doctors$/, async () => {
  const [ds, sp, cl] = await Promise.all([api('/admin/doctors'), api('/specialties'), api('/clinics')]);
  const opt = (arr, sel) => arr.map(x => `<option value="${Number(x.id)}" ${x.id === sel ? 'selected' : ''}>${esc(x.name)}</option>`).join('');
  app.innerHTML = `<h1>Doctors</h1><form id="nf" class="card"><h2 style="margin-top:0;font-size:1.1rem">Add doctor</h2><div class="grid"><div><label>Name</label><input name="name" maxlength="100" required></div><div><label>Email</label><input name="email" type="email" maxlength="150" required></div><div><label>Password (8+)</label><input name="password" type="password" minlength="8" maxlength="100" autocomplete="new-password" required></div>
  <div><label>Specialty</label><select name="specialty_id">${opt(sp)}</select></div><div><label>Clinic</label><select name="clinic_id">${opt(cl)}</select></div><div><label>Fee (EGP)</label><input name="fee" type="number" min="0" max="100000" value="200"></div></div><label>Bio</label><textarea name="bio" rows="2" maxlength="1000"></textarea><br><button>Add doctor</button></form>
  ${tbl(['Name', 'Email', 'Specialty', 'Clinic', 'Fee', 'Active', ''], ds.map(d => [esc(d.name), esc(d.email), `<select class="sp" data-id="${Number(d.id)}" aria-label="Specialty of ${esc(d.name)}">${opt(sp, d.specialty_id)}</select>`, `<select class="cl" aria-label="Clinic of ${esc(d.name)}">${opt(cl, d.clinic_id)}</select>`, `<input class="fee" type="number" min="0" max="100000" value="${Number(d.fee)}" style="width:90px" aria-label="Fee of ${esc(d.name)}">`, `<input class="act" type="checkbox" ${d.active ? 'checked' : ''} aria-label="${esc(d.name)} active">`, `<button class="sm">Save</button>`]), 'No doctors yet.')}`;
  $('#nf').onsubmit = act(async e => { e.preventDefault(); await api('/admin/doctors', 'POST', form(e.target)); toast('Doctor added'); router(); });
  document.querySelectorAll('.sp[data-id]').forEach(s => { const tr = s.closest('tr'); tr.querySelector('button').onclick = act(async () => {
    const d = ds.find(x => x.id == s.dataset.id);
    await api('/admin/doctors/' + d.id, 'PUT', { specialty_id: Number(tr.querySelector('.sp').value), clinic_id: Number(tr.querySelector('.cl').value), fee: Number(tr.querySelector('.fee').value), bio: d.bio, active: tr.querySelector('.act').checked }); toast('Saved'); }); });
}, ['admin']);
route(/^\/admin\/setup$/, async () => {
  const [sp, cl] = await Promise.all([api('/specialties'), api('/clinics')]);
  app.innerHTML = `<h1>Specialties and clinics</h1><div class="grid"><div class="card"><h2 style="margin-top:0;font-size:1.1rem">Specialties</h2>${sp.map(s => `<div class="row spread" style="margin-bottom:6px">${esc(s.name)}<button class="danger sm" data-sp="${Number(s.id)}" aria-label="Delete ${esc(s.name)}">Delete</button></div>`).join('') || '<p class="mut">None yet.</p>'}
  <form id="sf" class="row" style="margin-top:10px"><input name="name" placeholder="New specialty" aria-label="New specialty" maxlength="80" required style="flex:1"><button>Add</button></form></div>
  <div class="card"><h2 style="margin-top:0;font-size:1.1rem">Clinics</h2>${cl.map(c => `<div class="row spread" style="margin-bottom:6px"><span>${esc(c.name)} <span class="mut">${esc(c.area)}</span></span><button class="danger sm" data-cl="${Number(c.id)}" aria-label="Delete ${esc(c.name)}">Delete</button></div>`).join('') || '<p class="mut">None yet.</p>'}
  <form id="cf" style="margin-top:10px"><label>Clinic name</label><input name="name" maxlength="100" required><label>Area / city</label><input name="area" maxlength="60" required><label>Address</label><input name="address" maxlength="200"><br><br><button>Add clinic</button></form></div></div>`;
  $('#sf').onsubmit = act(async e => { e.preventDefault(); await api('/admin/specialties', 'POST', form(e.target)); toast('Specialty added'); router(); });
  $('#cf').onsubmit = act(async e => { e.preventDefault(); await api('/admin/clinics', 'POST', form(e.target)); toast('Clinic added'); router(); });
  document.querySelectorAll('[data-sp]').forEach(b => b.onclick = act(async () => { if (!confirmed('Delete this specialty?')) return; await api('/admin/specialties/' + b.dataset.sp, 'DELETE'); router(); }));
  document.querySelectorAll('[data-cl]').forEach(b => b.onclick = act(async () => { if (!confirmed('Delete this clinic?')) return; await api('/admin/clinics/' + b.dataset.cl, 'DELETE'); router(); }));
}, ['admin']);
route(/^\/admin\/appointments$/, async () => {
  let page = 1, status = '';
  app.innerHTML = `<h1>All bookings</h1><div class="row"><label style="margin:0">Show</label><select id="st" style="max-width:200px"><option value="">All</option><option value="confirmed">Confirmed</option><option value="completed">Completed</option><option value="cancelled">Cancelled</option></select></div><br><div id="list" aria-live="polite"></div><div id="pg"></div>`;
  const draw = act(async () => {
    const r = await api(`/admin/appointments?page=${page}${status ? '&status=' + status : ''}`);
    $('#list').innerHTML = tbl(['Date', 'Time', 'Patient', 'Doctor', 'Status', ''], r.items.map(a => [esc(a.date), esc(a.time), esc(a.patient), esc(a.doctor), badge(a.status), a.status === 'confirmed' ? `<button class="danger sm" data-c="${Number(a.id)}" aria-label="Cancel booking of ${esc(a.patient)} on ${esc(a.date)}">Cancel</button>` : '']), 'No bookings found.');
    $('#pg').innerHTML = pager(r, 'ap'); bindPager('ap', n => { page = n; return draw(); });
    document.querySelectorAll('[data-c]').forEach(b => b.onclick = act(async () => { if (!confirmed('Cancel this booking?')) return; await api(`/appointments/${b.dataset.c}/cancel`, 'POST'); toast('Booking cancelled'); draw(); }));
  });
  $('#st').onchange = e => { status = e.target.value; page = 1; draw(); }; await draw();
}, ['admin']);

router();
