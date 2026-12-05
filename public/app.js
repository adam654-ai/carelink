const $ = s => document.querySelector(s), app = $('#app');
let user = JSON.parse(localStorage.getItem('user') || 'null');
const token = () => localStorage.getItem('token');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const iso = d => d.toISOString().slice(0, 10);
const todayISO = () => iso(new Date());

async function api(path, method = 'GET', body) {
  const r = await fetch('/api' + path, { method, headers: { 'content-type': 'application/json', ...(token() ? { authorization: 'Bearer ' + token() } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { if (r.status === 401 && token()) { setUser(null, null); location.hash = '#/login'; } throw new Error(j.error || 'Request failed'); }
  return j;
}
function toast(msg, err) { const t = $('#toast'); t.textContent = msg; t.className = 'show' + (err ? ' err' : ''); setTimeout(() => t.className = '', 2800); }
function setUser(u, t) { user = u; if (u) { localStorage.setItem('user', JSON.stringify(u)); localStorage.setItem('token', t); } else { localStorage.removeItem('user'); localStorage.removeItem('token'); } renderNav(); }
const act = fn => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, true); } };
const form = f => Object.fromEntries(new FormData(f));
const initials = n => n.replace('Dr. ', '').split(' ').map(x => x[0]).slice(0, 2).join('');
const stars = r => r ? `<span class="stars">${'★'.repeat(Math.round(r))}${'☆'.repeat(5 - Math.round(r))}</span> ${r}` : '<span class="mut">No ratings yet</span>';
const badge = s => `<span class="badge ${s}">${s}</span>`;

function renderNav() {
  const l = (h, t) => `<a href="#/${h}" class="${location.hash === '#/' + h ? 'on' : ''}">${t}</a>`;
  let h = l('', 'Home') + l('doctors', 'Find a doctor');
  if (!user) h += l('login', 'Log in') + `<a class="btn" href="#/register">Sign up</a>`;
  else {
    if (user.role === 'patient') h += l('my', 'My appointments') + l('profile', 'My profile');
    if (user.role === 'doctor') h += l('doctor', 'Today') + l('doctor/history', 'All visits') + l('doctor/schedule', 'Schedule');
    if (user.role === 'admin') h += l('admin', 'Reports') + l('admin/doctors', 'Doctors') + l('admin/setup', 'Specialties & clinics') + l('admin/appointments', 'Bookings');
    h += `<span class="mut">${esc(user.name)}</span><button class="ghost sm" id="logout">Log out</button>`;
  }
  $('#nav').innerHTML = h;
  const lo = $('#logout'); if (lo) lo.onclick = async () => { try { await api('/logout', 'POST'); } catch {} setUser(null, null); location.hash = '#/'; };
}

// ---------- pages ----------
const routes = [];
const route = (re, fn, roles) => routes.push({ re, fn, roles });
async function router() {
  renderNav();
  const h = location.hash.slice(1) || '/';
  for (const r of routes) {
    const m = h.match(r.re);
    if (!m) continue;
    if (r.roles && (!user || !r.roles.includes(user.role))) { location.hash = '#/login'; return; }
    try { await r.fn(...m.slice(1)); } catch (e) { app.innerHTML = `<div class="card">${esc(e.message)}</div>`; }
    return;
  }
  app.innerHTML = '<div class="card">Page not found</div>';
}
window.addEventListener('hashchange', router);

route(/^\/$/, async () => {
  const sp = await api('/specialties');
  app.innerHTML = `<div class="hero"><h1>Book a doctor in a minute</h1><p>Search by specialty, name or area, pick a free time and you are done.</p>
  <a class="btn" style="background:#fff;color:var(--pd)" href="#/doctors">Find a doctor</a></div>
  <h2>Browse by specialty</h2><div class="row">${sp.map(s => `<a class="card" style="margin:0" href="#/doctors?specialty=${s.id}">${esc(s.name)}</a>`).join('')}</div>`;
});

route(/^\/login$/, () => {
  app.innerHTML = `<div class="card auth"><h2 style="margin-top:0">Log in</h2><form id="f"><label>Email</label><input name="email" type="email" required>
  <label>Password</label><input name="password" type="password" required><br><br><button style="width:100%">Log in</button></form>
  <p class="mut">No account? <a href="#/register">Sign up</a></p></div>`;
  $('#f').onsubmit = act(async e => { e.preventDefault(); const r = await api('/login', 'POST', form(e.target)); setUser(r.user, r.token); location.hash = { patient: '#/doctors', doctor: '#/doctor', admin: '#/admin' }[r.user.role]; });
});
route(/^\/register$/, () => {
  app.innerHTML = `<div class="card auth"><h2 style="margin-top:0">Create patient account</h2><form id="f"><label>Full name</label><input name="name" required>
  <label>Email</label><input name="email" type="email" required><label>Phone</label><input name="phone">
  <label>Password (6+ characters)</label><input name="password" type="password" minlength="6" required><br><br><button style="width:100%">Sign up</button></form></div>`;
  $('#f').onsubmit = act(async e => { e.preventDefault(); const r = await api('/register', 'POST', form(e.target)); setUser(r.user, r.token); toast('Welcome!'); location.hash = '#/profile'; });
});

route(/^\/doctors(?:\?(.*))?$/, async qs => {
  const params = new URLSearchParams(qs || '');
  const [sp, areas] = await Promise.all([api('/specialties'), api('/areas')]);
  app.innerHTML = `<h1>Find a doctor</h1><div class="filters"><input id="q" placeholder="Search by doctor name" value="${esc(params.get('q') || '')}">
  <select id="sp"><option value="">All specialties</option>${sp.map(s => `<option value="${s.id}" ${params.get('specialty') == s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select>
  <select id="ar"><option value="">All areas</option>${areas.map(a => `<option ${params.get('area') === a ? 'selected' : ''}>${esc(a)}</option>`).join('')}</select></div><div id="list" class="grid"></div>`;
  let timer;
  const load = act(async () => {
    const p = new URLSearchParams(); if ($('#q').value) p.set('q', $('#q').value); if ($('#sp').value) p.set('specialty', $('#sp').value); if ($('#ar').value) p.set('area', $('#ar').value);
    const ds = await api('/doctors?' + p);
    $('#list').innerHTML = ds.length ? ds.map(d => `<div class="card"><div class="row"><div class="avatar">${esc(initials(d.name))}</div><div><b>${esc(d.name)}</b><br><span class="mut">${esc(d.specialty)}</span></div></div>
    <p class="mut">${esc(d.clinic)}, ${esc(d.area)}<br>Fee: ${d.fee} EGP<br>${stars(d.rating)} ${d.review_count ? `(${d.review_count})` : ''}</p><a class="btn" href="#/doctor-view/${d.id}">View and book</a></div>`).join('') : '<p class="mut">No doctors match your search.</p>';
  });
  $('#q').oninput = () => { clearTimeout(timer); timer = setTimeout(load, 250); };
  $('#sp').onchange = load; $('#ar').onchange = load; load();
});

route(/^\/doctor-view\/(\d+)$/, async id => {
  const d = await api('/doctors/' + id);
  app.innerHTML = `<div class="card"><div class="row"><div class="avatar">${esc(initials(d.name))}</div><div><h1 style="font-size:1.4rem">${esc(d.name)}</h1><span class="mut">${esc(d.specialty)} · ${esc(d.clinic)}, ${esc(d.area)}</span></div></div>
  <p>${esc(d.bio)}</p><p>Fee: <b>${d.fee} EGP</b> · ${stars(d.rating)}</p>
  <p class="mut">Works: ${[...new Set(d.schedule.map(s => DAYS[s.weekday]))].join(', ') || 'no schedule yet'}</p></div>
  <div class="card"><h2 style="margin-top:0">Book an appointment</h2><label>Date</label><input type="date" id="date" min="${todayISO()}" value="${todayISO()}" style="max-width:220px">
  <div class="slots" id="slots"></div><label>Reason for visit (optional)</label><textarea id="reason" rows="2"></textarea><br><button id="book" disabled>Confirm booking</button></div>
  <h2>Patient reviews</h2>${d.reviews.length ? d.reviews.map(r => `<div class="card"><span class="stars">${'★'.repeat(r.rating)}</span> <b>${esc(r.patient)}</b><br>${esc(r.comment)}</div>`).join('') : '<p class="mut">No reviews yet.</p>'}`;
  let sel = null, seq = 0;
  const load = act(async () => {
    sel = null; $('#book').disabled = true; const my = ++seq;
    const s = await api(`/doctors/${id}/slots?date=${$('#date').value}`);
    if (my !== seq) return;
    $('#slots').innerHTML = s.length ? s.map(x => `<button class="slot" data-t="${x.time}" ${x.free ? '' : 'disabled'}>${x.time}</button>`).join('') : '<span class="mut">No available times on this day.</span>';
    document.querySelectorAll('.slot').forEach(b => b.onclick = () => { document.querySelectorAll('.slot').forEach(x => x.classList.remove('sel')); b.classList.add('sel'); sel = b.dataset.t; $('#book').disabled = false; });
  });
  $('#date').onchange = load; load();
  $('#book').onclick = act(async () => {
    if (!user) { toast('Please log in first', true); location.hash = '#/login'; return; }
    if (user.role !== 'patient') { toast('Only patients can book', true); return; }
    await api('/appointments', 'POST', { doctor_id: Number(id), date: $('#date').value, time: sel, reason: $('#reason').value });
    toast('Appointment confirmed'); location.hash = '#/my';
  });
});

route(/^\/profile$/, async () => {
  const p = await api('/profile');
  app.innerHTML = `<h1>My profile</h1><form id="f" class="card"><label>Full name</label><input name="name" value="${esc(p.name)}" required><label>Phone</label><input name="phone" value="${esc(p.phone)}">
  <label>Birth date</label><input type="date" name="birth_date" value="${esc(p.birth_date)}"><label>Gender</label><select name="gender"><option value="">-</option><option ${p.gender === 'male' ? 'selected' : ''}>male</option><option ${p.gender === 'female' ? 'selected' : ''}>female</option></select>
  <label>Chronic diseases</label><textarea name="chronic_diseases" rows="2">${esc(p.chronic_diseases)}</textarea><label>Allergies</label><textarea name="allergies" rows="2">${esc(p.allergies)}</textarea><br><button>Save</button></form>`;
  $('#f').onsubmit = act(async e => { e.preventDefault(); await api('/profile', 'PUT', form(e.target)); toast('Saved'); });
}, ['patient']);

route(/^\/my$/, async () => {
  const [list, rem] = await Promise.all([api('/my/appointments'), api('/my/reminders')]);
  const up = list.filter(a => a.status === 'confirmed' && a.date >= todayISO()), past = list.filter(a => !up.includes(a));
  app.innerHTML = `<h1>My appointments</h1>${rem.map(a => `<div class="alert">Reminder: ${a.date === todayISO() ? 'today' : 'tomorrow'} at ${a.time} with ${esc(a.doctor)} (${esc(a.clinic)}).</div>`).join('')}
  <h2>Upcoming</h2>${up.length ? up.map(a => `<div class="card"><div class="row spread"><div><b>${esc(a.doctor)}</b> · ${esc(a.specialty)}<br><span class="mut">${a.date} at ${a.time} · ${esc(a.clinic)}</span></div>
  <div class="row">${badge(a.status)}<button class="ghost sm" data-r="${a.id}" data-d="${a.doctor_id}">Reschedule</button><button class="danger sm" data-c="${a.id}">Cancel</button></div></div><div id="rs${a.id}"></div></div>`).join('') : '<p class="mut">Nothing booked. <a href="#/doctors">Find a doctor</a></p>'}
  <h2>History</h2>${past.map(a => `<div class="card"><div class="row spread"><div><b>${esc(a.doctor)}</b> · ${esc(a.specialty)}<br><span class="mut">${a.date} at ${a.time}</span></div>${badge(a.status)}</div>
  ${a.diagnosis ? `<p><b>Diagnosis:</b> ${esc(a.diagnosis)}<br><b>Prescription:</b> ${esc(a.prescription) || '-'}</p>` : ''}
  ${a.status === 'completed' ? (a.rating ? `<div>${stars(a.rating)}</div>` : `<form data-rev="${a.id}" class="row"><select name="rating" style="width:90px"><option>5</option><option>4</option><option>3</option><option>2</option><option>1</option></select><input name="comment" placeholder="Comment" style="flex:1"><button class="sm">Rate doctor</button></form>`) : ''}</div>`).join('') || '<p class="mut">No past visits.</p>'}`;
  document.querySelectorAll('[data-c]').forEach(b => b.onclick = act(async () => { if (!confirm('Cancel this appointment?')) return; await api(`/appointments/${b.dataset.c}/cancel`, 'POST'); toast('Cancelled'); router(); }));
  document.querySelectorAll('[data-rev]').forEach(f => f.onsubmit = act(async e => { e.preventDefault(); await api(`/appointments/${f.dataset.rev}/review`, 'POST', form(f)); toast('Thanks for your review'); router(); }));
  document.querySelectorAll('[data-r]').forEach(b => b.onclick = () => {
    const box = $('#rs' + b.dataset.r); let sel = null;
    box.innerHTML = `<hr><input type="date" min="${todayISO()}" value="${todayISO()}" style="max-width:200px"><div class="slots"></div><button class="sm" disabled>Move appointment</button>`;
    const [di, sl, go] = [box.querySelector('input'), box.querySelector('.slots'), box.querySelector('button')];
    const load = act(async () => { sel = null; go.disabled = true; const s = await api(`/doctors/${b.dataset.d}/slots?date=${di.value}`);
      sl.innerHTML = s.map(x => `<button class="slot" ${x.free ? '' : 'disabled'}>${x.time}</button>`).join('') || '<span class="mut">No times that day</span>';
      sl.querySelectorAll('.slot').forEach(x => x.onclick = () => { sl.querySelectorAll('.slot').forEach(y => y.classList.remove('sel')); x.classList.add('sel'); sel = x.textContent; go.disabled = false; }); });
    di.onchange = load; load();
    go.onclick = act(async () => { await api(`/appointments/${b.dataset.r}/reschedule`, 'PUT', { date: di.value, time: sel }); toast('Rescheduled'); router(); });
  });
}, ['patient']);

// ---------- doctor ----------
const apptTable = (list, withAction) => `<div class="tablewrap"><table><tr><th>Date</th><th>Time</th><th>Patient</th><th>Reason</th><th>Status</th><th></th></tr>${list.map(a => `<tr><td>${a.date}</td><td>${a.time}</td><td>${esc(a.patient)}</td><td>${esc(a.reason)}</td><td>${badge(a.status)}</td><td>${withAction ? `<a href="#/doctor/visit/${a.id}">${a.status === 'completed' ? 'View' : 'Open'}</a>` : ''}</td></tr>`).join('') || '<tr><td colspan="6" class="mut">Nothing here.</td></tr>'}</table></div>`;
route(/^\/doctor$/, async () => { const l = await api('/doctor/today'); app.innerHTML = `<h1>Today's appointments</h1><p class="mut">${todayISO()}</p>` + apptTable(l, true); }, ['doctor']);
route(/^\/doctor\/history$/, async () => { app.innerHTML = '<h1>All visits</h1>' + apptTable(await api('/doctor/appointments'), true); }, ['doctor']);
route(/^\/doctor\/visit\/(\d+)$/, async id => {
  const a = await api('/doctor/appointments/' + id), p = a.profile || {};
  app.innerHTML = `<h1>Visit: ${esc(a.patient)}</h1><div class="card"><p>${a.date} at ${a.time} ${badge(a.status)}</p><p><b>Reason:</b> ${esc(a.reason) || '-'}</p>
  <p><b>Phone:</b> ${esc(a.patient_phone) || '-'} · <b>Gender:</b> ${esc(p.gender) || '-'} · <b>Birth date:</b> ${esc(p.birth_date) || '-'}</p>
  <p><b>Chronic diseases:</b> ${esc(p.chronic_diseases) || '-'}<br><b>Allergies:</b> ${esc(p.allergies) || '-'}</p></div>
  ${a.status === 'cancelled' ? '<p class="mut">This appointment was cancelled.</p>' : `<form id="f" class="card"><label>Diagnosis</label><textarea name="diagnosis" rows="3" required>${esc(a.diagnosis)}</textarea>
  <label>Prescription</label><textarea name="prescription" rows="4">${esc(a.prescription)}</textarea><br><button>Save and mark completed</button></form>`}`;
  const f = $('#f'); if (f) f.onsubmit = act(async e => { e.preventDefault(); await api(`/doctor/appointments/${id}/visit`, 'PUT', form(f)); toast('Saved'); location.hash = '#/doctor'; });
}, ['doctor']);
route(/^\/doctor\/schedule$/, async () => {
  const { schedule, time_off } = await api('/doctor/schedule');
  app.innerHTML = `<h1>My schedule</h1><div class="card"><h3 style="margin-top:0">Weekly working hours</h3>${schedule.map(s => `<div class="row spread"><span>${DAYS[s.weekday]} ${s.start_time} to ${s.end_time} (${s.slot_minutes} min slots)</span><button class="danger sm" data-ds="${s.id}">Remove</button></div>`).join('') || '<p class="mut">No hours yet.</p>'}
  <form id="sf" class="row" style="margin-top:12px"><select name="weekday" style="width:140px">${DAYS.map((d, i) => `<option value="${i}">${d}</option>`).join('')}</select><input type="time" name="start_time" value="09:00" style="width:120px"><input type="time" name="end_time" value="14:00" style="width:120px"><input type="number" name="slot_minutes" value="30" min="10" max="120" style="width:90px"><button>Add</button></form></div>
  <div class="card"><h3 style="margin-top:0">Days off</h3>${time_off.map(t => `<div class="row spread"><span>${t.date} ${esc(t.reason)}</span><button class="danger sm" data-dt="${t.id}">Remove</button></div>`).join('') || '<p class="mut">None.</p>'}
  <form id="tf" class="row" style="margin-top:12px"><input type="date" name="date" min="${todayISO()}" style="width:170px" required><input name="reason" placeholder="Reason" style="flex:1"><button>Add day off</button></form></div>`;
  $('#sf').onsubmit = act(async e => { e.preventDefault(); const v = form(e.target); v.weekday = Number(v.weekday); await api('/doctor/schedule', 'POST', v); router(); });
  $('#tf').onsubmit = act(async e => { e.preventDefault(); await api('/doctor/time-off', 'POST', form(e.target)); router(); });
  document.querySelectorAll('[data-ds]').forEach(b => b.onclick = act(async () => { await api('/doctor/schedule/' + b.dataset.ds, 'DELETE'); router(); }));
  document.querySelectorAll('[data-dt]').forEach(b => b.onclick = act(async () => { await api('/doctor/time-off/' + b.dataset.dt, 'DELETE'); router(); }));
}, ['doctor']);

// ---------- admin ----------
route(/^\/admin$/, async () => {
  const r = await api('/admin/reports'), max = a => Math.max(1, ...a.map(x => x.n));
  const bars = (arr, key) => arr.map(x => `<div class="barrow"><span>${esc(x[key])}</span><div><div class="bar" style="width:${x.n / max(arr) * 100}%"></div></div><b>${x.n}</b></div>`).join('') || '<p class="mut">No data yet.</p>';
  app.innerHTML = `<h1>Reports</h1><div class="grid"><div class="card stat"><b>${r.totals.total || 0}</b>Bookings</div><div class="card stat"><b>${r.totals.confirmed || 0}</b>Upcoming</div><div class="card stat"><b>${r.totals.completed || 0}</b>Completed</div><div class="card stat"><b>${r.totals.cancelled || 0}</b>Cancelled</div><div class="card stat"><b>${r.patients}</b>Patients</div><div class="card stat"><b>${r.doctors}</b>Doctors</div></div>
  <div class="grid"><div class="card"><h3 style="margin-top:0">Most requested specialties</h3>${bars(r.top_specialties, 'name')}</div><div class="card"><h3 style="margin-top:0">Busiest doctors</h3>${bars(r.top_doctors, 'name')}</div></div>
  <div class="card"><h3 style="margin-top:0">Bookings per day (last 14 days with data)</h3>${bars(r.per_day, 'date')}</div>`;
}, ['admin']);
route(/^\/admin\/doctors$/, async () => {
  const [ds, sp, cl] = await Promise.all([api('/admin/doctors'), api('/specialties'), api('/clinics')]);
  const opt = (arr, sel) => arr.map(x => `<option value="${x.id}" ${x.id === sel ? 'selected' : ''}>${esc(x.name)}</option>`).join('');
  app.innerHTML = `<h1>Doctors</h1><form id="nf" class="card"><h3 style="margin-top:0">Add doctor</h3><div class="grid"><div><label>Name</label><input name="name" required></div><div><label>Email</label><input name="email" type="email" required></div><div><label>Password</label><input name="password" minlength="6" required></div>
  <div><label>Specialty</label><select name="specialty_id">${opt(sp)}</select></div><div><label>Clinic</label><select name="clinic_id">${opt(cl)}</select></div><div><label>Fee (EGP)</label><input name="fee" type="number" value="200"></div></div><label>Bio</label><textarea name="bio" rows="2"></textarea><br><button>Add doctor</button></form>
  <div class="tablewrap"><table><tr><th>Name</th><th>Email</th><th>Specialty</th><th>Clinic</th><th>Fee</th><th>Active</th><th></th></tr>${ds.map(d => `<tr data-id="${d.id}"><td>${esc(d.name)}</td><td>${esc(d.email)}</td>
  <td><select class="sp">${opt(sp, d.specialty_id)}</select></td><td><select class="cl">${opt(cl, d.clinic_id)}</select></td><td><input class="fee" type="number" value="${d.fee}" style="width:80px"></td><td><input class="act" type="checkbox" ${d.active ? 'checked' : ''} style="width:auto"></td><td><button class="sm">Save</button></td></tr>`).join('')}</table></div>`;
  $('#nf').onsubmit = act(async e => { e.preventDefault(); await api('/admin/doctors', 'POST', form(e.target)); toast('Doctor added'); router(); });
  document.querySelectorAll('tr[data-id]').forEach(tr => tr.querySelector('button').onclick = act(async () => {
    const d = ds.find(x => x.id == tr.dataset.id);
    await api('/admin/doctors/' + d.id, 'PUT', { specialty_id: tr.querySelector('.sp').value, clinic_id: tr.querySelector('.cl').value, fee: tr.querySelector('.fee').value, bio: d.bio, active: tr.querySelector('.act').checked }); toast('Saved'); }));
}, ['admin']);
route(/^\/admin\/setup$/, async () => {
  const [sp, cl] = await Promise.all([api('/specialties'), api('/clinics')]);
  app.innerHTML = `<h1>Specialties and clinics</h1><div class="grid"><div class="card"><h3 style="margin-top:0">Specialties</h3>${sp.map(s => `<div class="row spread">${esc(s.name)}<button class="danger sm" data-sp="${s.id}">Delete</button></div>`).join('')}
  <form id="sf" class="row" style="margin-top:10px"><input name="name" placeholder="New specialty" required style="flex:1"><button>Add</button></form></div>
  <div class="card"><h3 style="margin-top:0">Clinics</h3>${cl.map(c => `<div class="row spread"><span>${esc(c.name)} <span class="mut">${esc(c.area)}</span></span><button class="danger sm" data-cl="${c.id}">Delete</button></div>`).join('')}
  <form id="cf" style="margin-top:10px"><input name="name" placeholder="Clinic name" required><input name="area" placeholder="Area / city" required style="margin-top:6px"><input name="address" placeholder="Address" style="margin-top:6px"><br><br><button>Add clinic</button></form></div></div>`;
  $('#sf').onsubmit = act(async e => { e.preventDefault(); await api('/admin/specialties', 'POST', form(e.target)); router(); });
  $('#cf').onsubmit = act(async e => { e.preventDefault(); await api('/admin/clinics', 'POST', form(e.target)); router(); });
  document.querySelectorAll('[data-sp]').forEach(b => b.onclick = act(async () => { await api('/admin/specialties/' + b.dataset.sp, 'DELETE'); router(); }));
  document.querySelectorAll('[data-cl]').forEach(b => b.onclick = act(async () => { await api('/admin/clinics/' + b.dataset.cl, 'DELETE'); router(); }));
}, ['admin']);
route(/^\/admin\/appointments$/, async () => {
  const l = await api('/admin/appointments');
  app.innerHTML = `<h1>All bookings</h1><div class="tablewrap"><table><tr><th>Date</th><th>Time</th><th>Patient</th><th>Doctor</th><th>Status</th><th></th></tr>${l.map(a => `<tr><td>${a.date}</td><td>${a.time}</td><td>${esc(a.patient)}</td><td>${esc(a.doctor)}</td><td>${badge(a.status)}</td><td>${a.status === 'confirmed' ? `<button class="danger sm" data-c="${a.id}">Cancel</button>` : ''}</td></tr>`).join('')}</table></div>`;
  document.querySelectorAll('[data-c]').forEach(b => b.onclick = act(async () => { if (!confirm('Cancel booking?')) return; await api(`/appointments/${b.dataset.c}/cancel`, 'POST'); router(); }));
}, ['admin']);

router();
