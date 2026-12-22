import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;
const SECRET = process.env.CODE_SECRET || 'dev-secret-change-me';
const db = new DatabaseSync(process.env.DB_PATH || path.join(dir, 'data.db'));
db.exec(`
CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, role TEXT, name TEXT, salt TEXT, hash TEXT);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id TEXT, created INTEGER);
CREATE TABLE IF NOT EXISTS lectures(id INTEGER PRIMARY KEY, title TEXT, venue TEXT, starts INTEGER, live INTEGER);
CREATE TABLE IF NOT EXISTS checkins(lecture_id INTEGER, student_id TEXT, at INTEGER, PRIMARY KEY(lecture_id, student_id));
CREATE TABLE IF NOT EXISTS contacted(student_id TEXT PRIMARY KEY);`);

const hash = (pw, salt) => crypto.scryptSync(pw, salt, 32).toString('hex');

// Seed demo data on first run: 1 lecturer, 124 students, 9 past lectures, 1 live lecture
if (!db.prepare('SELECT 1 FROM users').get()) {
  const salt = crypto.randomBytes(8).toString('hex');
  const U = db.prepare('INSERT INTO users VALUES(?,?,?,?,?)');
  const ph = hash(process.env.DEMO_STUDENT_PASSWORD || 'student123', salt);
  U.run('lecturer@demo.ac.za', 'lecturer', 'Dr Dlamini', salt, hash(process.env.DEMO_LECTURER_PASSWORD || 'lecturer123', salt));
  const L = db.prepare('INSERT INTO lectures VALUES(?,?,?,?,?)'), C = db.prepare('INSERT INTO checkins VALUES(?,?,?)');
  for (let n = 1; n <= 10; n++) L.run(n, `Lecture ${n}: Programming 1`, 'LT 2', Date.now() - (10 - n) * 6048e5, n === 10 ? 1 : 0);
  for (let i = 1; i <= 124; i++) {
    const id = 'S2026-' + String(i).padStart(4, '0');
    U.run(id, 'student', 'Student ' + i, salt, ph);
    for (let n = 1; n <= 9; n++) {
      const here = i === 1 ? n <= 4 : i === 2 ? n <= 6 : i === 3 ? n % 2 === 1 : Math.random() < 0.92;
      if (here) C.run(n, id, Date.now());
    }
  }
}

const ALPHA = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789', STEP = 30000;
const win = () => Math.floor(Date.now() / STEP);
const codeFor = (lid, w) => { const h = crypto.createHmac('sha256', SECRET).update(lid + ':' + w).digest(); return Array.from({ length: 6 }, (_, i) => ALPHA[h[i] % ALPHA.length]).join(''); };
const valid = (lid, c) => [win(), win() - 1].some(w => codeFor(lid, w) === c); // current + previous window
const live = () => db.prepare('SELECT * FROM lectures WHERE live=1').get();

const json = (res, c, o) => { res.writeHead(c, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
const body = req => new Promise(r => { let b = ''; req.on('data', d => { b += d; if (b.length > 1e4) req.destroy(); }); req.on('end', () => { try { r(JSON.parse(b || '{}')); } catch { r({}); } }); });
const who = req => db.prepare('SELECT u.id,u.role,u.name FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=?').get((req.headers.authorization || '').slice(7));
const tries = new Map();

function risk() {
  const ls = db.prepare('SELECT id FROM lectures WHERE live=0 ORDER BY id').all().map(r => r.id);
  const st = db.prepare("SELECT id FROM users WHERE role='student'").all().map(r => r.id);
  const got = new Set(db.prepare("SELECT lecture_id||':'||student_id k FROM checkins").all().map(r => r.k));
  const done = new Set(db.prepare('SELECT student_id FROM contacted').all().map(r => r.student_id));
  const sum = a => a.reduce((x, y) => x + y, 0);
  return st.map(id => {
    const a = ls.map(l => got.has(l + ':' + id) ? 1 : 0), n = a.length, h = Math.floor(n / 2);
    const pct = sum(a) / n * 100; let cons = 0; for (let i = n - 1; i >= 0 && !a[i]; i--) cons++;
    const p = sum(a.slice(0, h)) / h * 100, l = sum(a.slice(h)) / (n - h) * 100;
    const s = Math.min(99, Math.round((100 - pct) * .9 + cons * 9 + Math.max(0, p - l) * .15));
    const why = []; if (cons >= 2) why.push(`missed the last ${cons} sessions`); why.push(`attendance ${Math.round(pct)}%`);
    if (p - l >= 30) why.push(`down from ${Math.round(p)}% to ${Math.round(l)}% in recent weeks`);
    return { id, a, s, why: why.join(', '), contacted: done.has(id) };
  }).sort((x, y) => y.s - x.s);
}

async function api(req, res, p) {
  if (p === 'login' && req.method === 'POST') {
    const ip = req.socket.remoteAddress, t = tries.get(ip) || { n: 0, at: Date.now() };
    if (Date.now() - t.at > 6e4) { t.n = 0; t.at = Date.now(); }
    if (++t.n > 10) { tries.set(ip, t); return json(res, 429, { error: 'Too many attempts. Wait a minute and try again.' }); }
    tries.set(ip, t);
    const b = await body(req), u = db.prepare('SELECT * FROM users WHERE id=?').get(String(b.id || '').trim().toLowerCase() === 'lecturer@demo.ac.za' ? 'lecturer@demo.ac.za' : String(b.id || '').trim().toUpperCase());
    if (!u || !crypto.timingSafeEqual(Buffer.from(hash(String(b.password || ''), u.salt)), Buffer.from(u.hash))) return json(res, 401, { error: 'Wrong ID or password.' });
    const token = crypto.randomBytes(24).toString('hex');
    db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(token, u.id, Date.now());
    return json(res, 200, { token, role: u.role, name: u.name });
  }
  const me = who(req);
  if (!me) return json(res, 401, { error: 'Please sign in.' });
  const lec = me.role === 'lecturer', lv = live();
  if (p === 'lecture' && req.method === 'GET') {
    if (!lec) return json(res, 403, { error: 'Lecturers only.' });
    const enrolled = db.prepare("SELECT COUNT(*) c FROM users WHERE role='student'").get().c;
    return json(res, 200, { title: lv.title, venue: lv.venue, enrolled, code: codeFor(lv.id, win()), left: Math.ceil((STEP - Date.now() % STEP) / 1000), count: db.prepare('SELECT COUNT(*) c FROM checkins WHERE lecture_id=?').get(lv.id).c });
  }
  if (p === 'checkin' && req.method === 'POST') {
    if (lec) return json(res, 403, { error: 'Students only.' });
    const c = String((await body(req)).code || '').toUpperCase();
    if (!valid(lv.id, c)) return json(res, 400, { error: 'That code has expired or is wrong. Check the screen for the new one.' });
    const r = db.prepare('INSERT OR IGNORE INTO checkins VALUES(?,?,?)').run(lv.id, me.id, Date.now());
    return r.changes ? json(res, 200, { message: 'Checked in. You’re marked present.' }) : json(res, 409, { error: 'You have already checked in to this session.' });
  }
  if (p === 'me' && req.method === 'GET') {
    const h = db.prepare('SELECT l.id, EXISTS(SELECT 1 FROM checkins c WHERE c.lecture_id=l.id AND c.student_id=?) p FROM lectures l WHERE l.live=0 ORDER BY l.id').all(me.id).map(r => r.p);
    return json(res, 200, { history: h });
  }
  if (p === 'risk' && req.method === 'GET') {
    if (!lec) return json(res, 403, { error: 'Lecturers only.' });
    const rows = risk(); return json(res, 200, { total: rows.length, rows: rows.filter(r => r.s >= 35) });
  }
  if (p === 'contact' && req.method === 'POST') {
    if (!lec) return json(res, 403, { error: 'Lecturers only.' });
    const id = String((await body(req)).id || '');
    if (!db.prepare("SELECT 1 FROM users WHERE id=? AND role='student'").get(id)) return json(res, 404, { error: 'No such student.' });
    if (db.prepare('DELETE FROM contacted WHERE student_id=?').run(id).changes === 0) db.prepare('INSERT INTO contacted VALUES(?)').run(id);
    return json(res, 200, { ok: true });
  }
  json(res, 404, { error: 'Not found.' });
}

http.createServer((req, res) => {
  const p = new URL(req.url, 'http://x').pathname;
  if (p.startsWith('/api/')) return api(req, res, p.slice(5)).catch(e => { console.error(e); json(res, 500, { error: 'Something went wrong.' }); });
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'x-content-type-options': 'nosniff' });
  res.end(fs.readFileSync(path.join(dir, 'public/index.html')));
}).listen(PORT, () => console.log('Register running on :' + PORT));
