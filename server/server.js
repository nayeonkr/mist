// 낙서 중계 서버: 같은 방에 있는 사람들에게 낙서를 그대로 전달해요. 아무것도 저장하지 않아요.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer, WebSocket } = require('ws');
const webpush = require('web-push');

const PORT = Number(process.env.PORT) || 8080;
const ROOM_RE = /^[A-Z0-9]{6,12}$/;
const MAX_DATA = 1000000;      // 낙서·사진 데이터 최대 길이 (main.js와 같아야 해요)
const COOLDOWN = 1500;         // 한 사람이 연달아 보낼 수 있는 간격
const JOIN_TIMEOUT = 5000;
const PING_EVERY = 25000;

const rooms = new Map();       // 방 코드 → 연결 목록
const REACTIONS = ['❤️', '😂', '👍', '😮'];
const REACT_COOLDOWN = 400;
// 리액션을 누구에게 돌려줄지: 낙서 번호 → 보낸 사람 연결 (최근 300개만)
const senders = new Map();
function rememberSender(id, ws) {
  senders.set(id, ws);
  while (senders.size > 300) senders.delete(senders.keys().next().value);
}

// 지난 낙서: 방마다 최근 낙서 몇 개를 메모리에 들고 있어요 (위젯·'지난 낙서 보기'용. 서버가 다시 켜지면 사라져요)
// 귓속말은 남기지 않아요
const HISTORY_TTL = 7 * 24 * 3600 * 1000;    // 7일 지나면 지워요
const HISTORY_PER_ROOM = 3;                  // 방마다 최근 3개
const HISTORY_ROOM_BYTES = 5 * 1000 * 1000;  // 방마다 5MB까지
const HISTORY_TOTAL_BYTES = 60 * 1000 * 1000; // 서버 전체 60MB까지 (넘으면 오래 조용했던 방부터 지워요)
const history = new Map();                   // 방 코드 → [{ id, name, d, aspect, at }] (오래된 것부터)
let historyBytes = 0;
const sizeOf = item => item.d.length + 200;
function dropRoom(room) {
  for (const it of history.get(room) || []) historyBytes -= sizeOf(it);
  history.delete(room);
}
function remember(room, item) {
  const list = history.get(room) || [];
  history.delete(room); history.set(room, list);   // 맨 뒤로 옮겨서 '최근에 쓴 방' 순서를 유지해요
  list.push(item); historyBytes += sizeOf(item);
  let roomBytes = list.reduce((n, it) => n + sizeOf(it), 0);
  while (list.length > HISTORY_PER_ROOM || (list.length > 1 && roomBytes > HISTORY_ROOM_BYTES)) {
    const old = list.shift(); historyBytes -= sizeOf(old); roomBytes -= sizeOf(old);
  }
  while (historyBytes > HISTORY_TOTAL_BYTES && history.size > 1) dropRoom(history.keys().next().value);
}
const recent = room => (history.get(room) || []).filter(it => it.at >= Date.now() - HISTORY_TTL);
setInterval(() => {
  const old = Date.now() - HISTORY_TTL;
  for (const [room, list] of history) {
    while (list.length && list[0].at < old) historyBytes -= sizeOf(list.shift());
    if (!list.length) history.delete(room);
  }
}, 3600 * 1000);

/* ---------- 휴대폰 알림 (웹 푸시) ---------- */
// Fly.io 비밀값 VAPID_PUBLIC·VAPID_PRIVATE이 있어야 켜져요.
// 알림 구독은 메모리에만 있어요. 휴대폰에서 mist를 열 때마다 다시 알려 주니까, 서버가 다시 켜져도 한 번 열면 돌아와요
const PUSH_ON = !!(process.env.VAPID_PUBLIC && process.env.VAPID_PRIVATE);
if (PUSH_ON) webpush.setVapidDetails('https://mist-relay-gtsy3.fly.dev', process.env.VAPID_PUBLIC, process.env.VAPID_PRIVATE);
const DEVICE_RE = /^[A-Za-z0-9_-]{8,40}$/;
const PUSH_MAX = 3000;
const subs = new Map();   // 구독 주소 → { sub, device, rooms: Map(방 코드 → 방 이름), dnd, at }

function addSub(ws, m) {
  const sub = m.sub, ep = sub?.endpoint;
  if (typeof ep !== 'string' || ep.length > 1000 || !/^https:\/\//.test(ep)) return;
  if (typeof sub.keys?.p256dh !== 'string' || typeof sub.keys?.auth !== 'string' || sub.keys.p256dh.length > 200 || sub.keys.auth.length > 100) return;
  if (!ws.device) return;
  let s = subs.get(ep);
  if (!s) {
    if (subs.size >= PUSH_MAX) subs.delete(subs.keys().next().value);
    s = { rooms: new Map() };
    subs.set(ep, s);
  }
  s.sub = { endpoint: ep, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } };
  s.device = ws.device; s.dnd = ws.dnd; s.at = Date.now();
  s.rooms.set(ws.room, String(m.label || ws.room).trim().slice(0, 20) || ws.room);
  while (s.rooms.size > 10) s.rooms.delete(s.rooms.keys().next().value);
}

// 그 휴대폰이 지금 mist 화면을 보고 있으면 알림을 안 보내요 (화면에 바로 뜨니까)
const watching = (room, device) => [...(rooms.get(room) || [])].some(p => p.device === device && !p.away && p.readyState === WebSocket.OPEN);

function notify(room, from, whisperTo) {
  if (!PUSH_ON) return;
  for (const [ep, s] of subs) {
    if (!s.rooms.has(room) || s.dnd || s.device === from.device) continue;
    if (whisperTo && s.device !== whisperTo.device) continue;
    if (watching(room, s.device)) continue;
    const where = s.rooms.size > 1 ? `[${s.rooms.get(room)}] ` : '';
    const body = whisperTo ? `${where}🤫 ${from.name}님이 귓속말 낙서를 보냈어요` : `${where}${from.name}님이 낙서를 보냈어요`;
    webpush.sendNotification(s.sub, JSON.stringify({ title: 'mist', body, room }), { TTL: 6 * 3600, urgency: 'high', topic: room, timeout: 8000 })
      .catch(err => { if (err.statusCode === 404 || err.statusCode === 410) subs.delete(ep); });
  }
}

/* ---------- 휴대폰용 웹페이지 (web 폴더) ---------- */
// 서버가 켜질 때 한 번 읽어 두고, 정해진 파일만 보여줘요
const WEB_TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.webmanifest': 'application/manifest+json; charset=utf-8' };
const WEB_FILES = {};
for (const name of fs.readdirSync(path.join(__dirname, 'web'))) {
  const type = WEB_TYPES[path.extname(name)];
  if (type) WEB_FILES['/' + name] = { type, body: fs.readFileSync(path.join(__dirname, 'web', name)) };
}
WEB_FILES['/'] = WEB_FILES['/index.html'];
const hostOf = req => (/^[a-z0-9.:-]+$/i.test(req.headers.host || '') ? req.headers.host : 'localhost');

/* ---------- 관리자 페이지: 지금 열린 방과 방마다 누가 있는지 ---------- */
// Fly.io 비밀값 ADMIN_PASSWORD를 정해야 열려요. 안 정하면 페이지 자체가 없어요.
// 브라우저에서 /admin 으로 들어가면 아이디·비밀번호를 물어요 (아이디는 아무거나, 비밀번호만 맞으면 돼요)
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const startedAt = Date.now();

function passwordOk(req) {
  const m = /^Basic (.+)$/.exec(req.headers.authorization || '');
  if (!m || !ADMIN_PASSWORD) return false;
  const given = Buffer.from(m[1], 'base64').toString('utf8').replace(/^[^:]*:/, '');
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(ADMIN_PASSWORD).digest();
  return crypto.timingSafeEqual(a, b);
}

function snapshot() {
  const list = [...rooms].map(([code, members]) => ({
    room: code,
    count: members.size,
    people: [...members].map(ws => ({ name: ws.name, since: ws.joinedAt })).sort((x, y) => x.since - y.since)
  })).sort((x, y) => y.count - x.count || x.room.localeCompare(y.room));
  return { rooms: list, roomCount: list.length, people: list.reduce((n, r) => n + r.count, 0), now: Date.now(), startedAt };
}

const esc = t => String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const ago = ms => { const m = Math.floor(ms / 60000); return m < 1 ? '방금' : m < 60 ? `${m}분 전` : `${Math.floor(m / 60)}시간 ${m % 60}분 전`; };

function adminPage(snap) {
  const rows = snap.rooms.map(r => `
    <section>
      <h2><code>${esc(r.room)}</code><span>${r.count}명</span></h2>
      <ul>${r.people.map(p => `<li><b>${esc(p.name)}</b><small>${ago(snap.now - p.since)} 들어옴</small></li>`).join('')}</ul>
    </section>`).join('');
  return `<!doctype html><html lang="ko"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="10">
<title>mist 관리자</title>
<style>
  body { font: 15px/1.5 -apple-system, "Apple SD Gothic Neo", "Malgun Gothic", sans-serif; color: #103b57; background: #f3faff; margin: 0; padding: 32px 20px; }
  main { max-width: 640px; margin: 0 auto; }
  h1 { font-size: 22px; margin: 0 0 4px; }
  .sum { color: #486e85; margin: 0 0 24px; }
  section { background: #fff; border: 1px solid #c6e6f8; border-radius: 14px; padding: 14px 18px; margin-bottom: 12px; }
  h2 { display: flex; justify-content: space-between; align-items: center; font-size: 16px; margin: 0 0 8px; }
  h2 code { font-size: 16px; letter-spacing: .04em; }
  h2 span { font-size: 13px; color: #006ca8; background: #e7f6ff; border-radius: 999px; padding: 2px 10px; }
  ul { list-style: none; margin: 0; padding: 0; }
  li { display: flex; justify-content: space-between; padding: 6px 0; border-top: 1px solid #eef6fb; }
  li:first-child { border-top: 0; }
  small { color: #486e85; }
  .empty { color: #486e85; background: #fff; border-radius: 14px; padding: 24px; text-align: center; }
</style>
<main>
  <h1>mist 관리자</h1>
  <p class="sum">열린 방 ${snap.roomCount}개 · 접속한 사람 ${snap.people}명 · 10초마다 새로 고침 · 서버 켜진 지 ${ago(snap.now - snap.startedAt).replace(' 전', '')}</p>
  ${rows || '<p class="empty">지금 열린 방이 없어요</p>'}
</main></html>`;
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/admin' || url.pathname === '/admin.json') {
    if (!ADMIN_PASSWORD) { res.writeHead(404); return res.end(); }
    const headers = { 'cache-control': 'no-store', 'x-robots-tag': 'noindex', 'x-frame-options': 'DENY' };
    if (!passwordOk(req)) {
      // 비밀번호가 틀리면 1초 기다렸다가 답해요 (마구 넣어 보기 방지)
      return setTimeout(() => {
        res.writeHead(401, { ...headers, 'www-authenticate': 'Basic realm="mist admin", charset="UTF-8"', 'content-type': 'text/plain; charset=utf-8' });
        res.end('비밀번호가 필요해요\n');
      }, 1000);
    }
    const snap = snapshot();
    if (url.pathname === '/admin.json') {
      res.writeHead(200, { ...headers, 'content-type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify(snap));
    }
    res.writeHead(200, { ...headers, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'" });
    return res.end(adminPage(snap));
  }
  if (req.method === 'GET' || req.method === 'HEAD') {
    const file = WEB_FILES[url.pathname];
    if (file) {
      res.writeHead(200, {
        'content-type': file.type, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY',
        'content-security-policy': `default-src 'self'; img-src 'self' data: blob:; connect-src 'self' wss://${hostOf(req)} ws://${hostOf(req)}; style-src 'self'; script-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`
      });
      return res.end(req.method === 'HEAD' ? undefined : file.body);
    }
  }
  // 위젯이 가져가는 방의 최근 낙서. 방 코드는 주소에 남지 않게 헤더로 받아요
  if (url.pathname === '/latest' && req.method === 'GET') {
    const room = String(req.headers['x-mist-room'] || '').toUpperCase();
    if (!ROOM_RE.test(room)) { res.writeHead(400); return res.end(); }
    const item = recent(room).at(-1);
    if (!item) { res.writeHead(204, { 'cache-control': 'no-store' }); return res.end(); }
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    return res.end(JSON.stringify(item));
  }
  // 휴대폰 알림용 공개 열쇠 (비밀 아님)
  if (url.pathname === '/push-key') {
    if (!PUSH_ON) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
    return res.end(process.env.VAPID_PUBLIC);
  }
  if (url.pathname === '/health') {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    return res.end('mist ok\n');
  }
  res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
  res.end('없는 페이지예요\n');
});
const wss = new WebSocketServer({ server, maxPayload: MAX_DATA + 4096 });

const send = (ws, msg) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg)); };

function broadcastCount(room) {
  const members = rooms.get(room);
  if (!members) return;
  // 방에 누가 있는지: 이름과 방해 금지 여부 (들어온 순서대로)
  const list = [...members].sort((a, b) => a.joinedAt - b.joinedAt).map(w => ({ id: w.id, name: w.name, dnd: !!w.dnd }));
  for (const ws of members) send(ws, { type: 'room', count: members.size, members: list });
}

function leave(ws) {
  const members = rooms.get(ws.room);
  if (!members) return;
  members.delete(ws);
  if (members.size) broadcastCount(ws.room); else rooms.delete(ws.room);
}

wss.on('connection', ws => {
  ws.alive = true;
  ws.lastSent = 0;
  const joinTimer = setTimeout(() => { if (!ws.room) ws.close(4001, 'join timeout'); }, JOIN_TIMEOUT);

  ws.on('pong', () => { ws.alive = true; });

  ws.on('message', (raw, isBinary) => {
    if (isBinary) return;
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m !== 'object') return;

    if (m.type === 'join') {
      if (ws.room) return;
      const room = String(m.room || '').toUpperCase();
      const name = String(m.name || '').trim().slice(0, 20);
      if (!ROOM_RE.test(room) || !name) { send(ws, { type: 'error', error: '방 코드나 이름이 올바르지 않아요' }); ws.close(4000, 'bad join'); return; }
      clearTimeout(joinTimer);
      ws.room = room; ws.name = name; ws.joinedAt = Date.now();
      ws.id = crypto.randomBytes(6).toString('base64url');
      ws.dnd = m.dnd === true;
      ws.device = typeof m.device === 'string' && DEVICE_RE.test(m.device) ? m.device : null;
      send(ws, { type: 'hello', id: ws.id });
      if (!rooms.has(room)) rooms.set(room, new Set());
      rooms.get(room).add(ws);
      broadcastCount(room);
      return;
    }

    if (m.type === 'doodle') {
      const ack = (ok, error) => send(ws, { type: 'ack', ref: m.ref, ok, error });
      if (!ws.room) return ack(false, '방에 먼저 들어가야 해요');
      if (typeof m.d !== 'string' || m.d.length < 3 || m.d.length > MAX_DATA) return ack(false, '낙서가 너무 커요');
      if (typeof m.aspect !== 'number' || !(m.aspect >= 0.25 && m.aspect <= 4)) return ack(false, '화면 정보가 이상해요');
      // 귓속말: 방 안의 한 사람에게만
      let target = null;
      if (m.to != null) {
        target = [...rooms.get(ws.room)].find(p => p.id === m.to && p !== ws);
        if (!target || target.readyState !== WebSocket.OPEN) return ack(false, '받을 사람이 방에 없어요');
      }
      const now = Date.now();
      if (now - ws.lastSent < COOLDOWN) return ack(false, '조금만 천천히 보내주세요');
      ws.lastSent = now;
      // 서버에 도착한 순서가 곧 모두에게 보이는 순서예요
      const item = { id: crypto.randomUUID(), name: ws.name, d: m.d, aspect: m.aspect, at: now };
      rememberSender(item.id, ws);
      if (target) {
        target.send(JSON.stringify({ type: 'doodle', id: item.id, name: item.name, d: item.d, aspect: item.aspect, whisper: true }));
        notify(ws.room, ws, target);
        return ack(true);
      }
      remember(ws.room, item);   // 귓속말은 위젯에 남기지 않아요
      const out = JSON.stringify({ type: 'doodle', id: item.id, name: item.name, d: item.d, aspect: item.aspect });
      for (const peer of rooms.get(ws.room)) {
        if (peer !== ws && peer.readyState === WebSocket.OPEN) peer.send(out);
      }
      notify(ws.room, ws, null);
      return ack(true);
    }

    // 방해 금지 켜고 끄기 → 방 사람들 목록에 🌙로 보여요
    if (m.type === 'status') {
      if (!ws.room) return;
      const dnd = m.dnd === true;
      if (typeof m.away === 'boolean') ws.away = m.away;   // 휴대폰에서 다른 앱을 보고 있는지
      if (ws.device) for (const s of subs.values()) if (s.device === ws.device) s.dnd = dnd;
      if (dnd !== ws.dnd) { ws.dnd = dnd; broadcastCount(ws.room); }
      return;
    }

    // 지난 낙서 달라고 하면 이 방의 최근 낙서를 보내줘요 (오래된 것부터)
    if (m.type === 'history') {
      if (!ws.room) return;
      const now = Date.now();
      if (now - (ws.lastHistory || 0) < 2000) return;
      ws.lastHistory = now;
      return send(ws, { type: 'history', items: recent(ws.room) });
    }

    // 휴대폰 알림 받기 / 그만 받기
    if (m.type === 'push') {
      if (!ws.room || !PUSH_ON) return;
      if (m.off === true) {
        const s = subs.get(m.sub?.endpoint);
        if (s && s.device === ws.device) { s.rooms.delete(ws.room); if (!s.rooms.size) subs.delete(m.sub.endpoint); }
        return;
      }
      return addSub(ws, m);
    }

    // 리액션: 받은 낙서에 ❤️ 😂 👍 😮 → 그 낙서를 보낸 사람에게만
    if (m.type === 'react') {
      if (!ws.room || !REACTIONS.includes(m.emoji) || typeof m.id !== 'string') return;
      const now = Date.now();
      if (now - (ws.lastReact || 0) < REACT_COOLDOWN) return;
      ws.lastReact = now;
      const to = senders.get(m.id);
      if (!to || to === ws || to.room !== ws.room) return;
      send(to, { type: 'react', name: ws.name, emoji: m.emoji });
    }
  });

  ws.on('close', () => { clearTimeout(joinTimer); leave(ws); });
  ws.on('error', () => {});
});

// 끊긴 연결 정리
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) { ws.terminate(); continue; }
    ws.alive = false;
    ws.ping();
  }
}, PING_EVERY);

server.listen(PORT, '0.0.0.0', () => console.log(`mist server on :${PORT}`));
