// mist 휴대폰용 웹페이지: 컴퓨터용 mist와 같은 서버, 같은 방에서 낙서를 주고받아요
{
const $ = id => document.getElementById(id);

const COLORS = ['#111111', '#ffffff', '#ff3b30', '#ffcc00', '#34c759', '#0a84ff', '#af52de'];
const SIZES = [6, 12, 24];         // 펜 굵기: 그리는 칸 너비의 1/1000 단위 (휴대폰은 화면이 좁아서 컴퓨터보다 굵게)
const PREC = 10000;                // 좌표를 0~10000 정수로 보내요 (컴퓨터용과 같아요)
const PEN_SPEED = 0.45;            // 받은 낙서가 그려지는 펜 속도 (px/ms)
const STROKE_PAUSE = 150;
const MAX_DRAW_MS = 6000;
const HOLD_MS = 6000;
const FADE_MS = 700;
const GAP_MS = 3000;               // 겹쳐 온 다음 낙서까지 쉬는 시간
const MAX_QUEUE = 30;
const PHOTO_HOLD_MS = 6000;
const PHOTO_MAX = 900000;
const PHOTO_RE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
const ROOM_RE = /^[A-Z0-9]{6,12}$/;
const HEX_RE = /^#[0-9a-f]{6}$/i;
const SEND_TIMEOUT = 15000;

const sleep = ms => new Promise(r => setTimeout(r, ms));
const nextFrame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
const store = {
  get: k => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* 사생활 보호 모드 */ } }
};

/* ---------- 이름·방 (방은 여러 개) ---------- */
const MAX_ROOMS = 5;
function loadRooms() {
  try {
    const r = JSON.parse(store.get('rooms') || 'null');
    if (Array.isArray(r)) return r.filter(x => ROOM_RE.test(x?.code || '')).slice(0, MAX_ROOMS).map(x => ({ code: x.code, label: String(x.label || '').slice(0, 12) }));
  } catch {}
  const old = store.get('room');   // 예전 버전은 방이 하나였어요
  return ROOM_RE.test(old || '') ? [{ code: old, label: '' }] : [];
}
let profile = { name: store.get('name') || '', rooms: loadRooms() };
const saveProfile = () => { store.set('name', profile.name); store.set('rooms', JSON.stringify(profile.rooms)); };
const labelOf = code => profile.rooms.find(r => r.code === code)?.label || code;
const roomTitle = code => { const l = profile.rooms.find(r => r.code === code)?.label; return l || `방 ${code}`; };
const many = () => profile.rooms.length > 1;

// 휴대폰 알림용 기기 번호 (내 휴대폰에는 내 낙서 알림이 안 오게)
let device = store.get('device');
if (!/^[A-Za-z0-9_-]{8,40}$/.test(device || '')) {
  device = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(12)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  store.set('device', device);
}

// 초대 링크(…/#ABCD1234)로 들어오면 그 방을 추가할지 물어봐요
let linkRoom = decodeURIComponent(location.hash.slice(1)).toUpperCase();
if (ROOM_RE.test(linkRoom)) history.replaceState(null, '', location.pathname);
else linkRoom = '';

// 처음 화면 = 이름 + 방 추가 화면
function showSetup(error = '', code = '') {
  const first = !profile.rooms.length;
  $('name').value = profile.name;
  $('room').value = code;
  $('label').value = '';
  $('err').textContent = error;
  $('setupTitle').textContent = first ? '같은 방 친구들 화면에 낙서를 보내요.' : code ? '이 방에 들어갈까요?' : '방을 추가하거나 이름을 바꿔요.';
  $('enter').textContent = first ? '들어가기' : '저장';
  $('cancelSetup').hidden = first;
  $('room').required = first;
  document.body.className = 'setup';
  togglePanel(false);
}
function showMain() {
  document.body.className = 'main';
  paintRooms();
  requestAnimationFrame(() => { sizeBoard(); paintTools(); redraw(); });
}

$('gen').onclick = () => {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   // 헷갈리는 I, O, 0, 1은 뺐어요
  const r = crypto.getRandomValues(new Uint8Array(8));
  $('room').value = Array.from(r, n => abc[n % abc.length]).join('');
  $('err').textContent = '';
};
$('room').oninput = () => { $('room').value = $('room').value.toUpperCase().replace(/[^A-Z0-9]/g, ''); };
$('cancelSetup').onclick = () => showMain();

$('setup').onsubmit = e => {
  e.preventDefault();
  const name = $('name').value.trim().slice(0, 20);
  const code = $('room').value.trim().toUpperCase();
  const label = $('label').value.trim().slice(0, 12);
  if (!name) return void ($('err').textContent = '이름을 적어 주세요');
  if (code || !profile.rooms.length) {
    if (!ROOM_RE.test(code)) return void ($('err').textContent = '방 코드는 영문·숫자 6~12자예요');
    const had = profile.rooms.find(r => r.code === code);
    if (had) { if (label) had.label = label; }
    else if (profile.rooms.length >= MAX_ROOMS) return void ($('err').textContent = `방은 ${MAX_ROOMS}개까지 넣을 수 있어요`);
    else { profile.rooms.push({ code, label }); sendRoom = code; }
  }
  const nameChanged = name !== profile.name;
  profile.name = name;
  saveProfile();
  document.activeElement?.blur();
  showMain();
  syncRooms(nameChanged);
};

// 위쪽 방 버튼을 누르면: 방마다 누가 있는지 + 방해 금지 + 소리 + 알림 + 지난 낙서
const panelOpen = () => !$('panel').hidden;
function togglePanel(on = !panelOpen()) {
  $('panel').hidden = !on;
  $('roomBtn').setAttribute('aria-expanded', on);
  if (on) paintPeople();
}
$('roomBtn').onclick = e => { e.stopPropagation(); togglePanel(); };
document.addEventListener('pointerdown', e => { if (panelOpen() && !e.target.closest('#panel, #roomBtn')) togglePanel(false); });
$('editProfile').onclick = () => showSetup();
$('addRoom').onclick = () => showSetup();

let prefs = { dnd: store.get('dnd') === '1', sound: store.get('sound') !== '0' };
$('dnd').checked = prefs.dnd; $('sound').checked = prefs.sound;
const sendStatus = () => sendAll({ type: 'status', dnd: prefs.dnd, away: document.hidden });
$('dnd').onchange = () => {
  prefs.dnd = $('dnd').checked; store.set('dnd', prefs.dnd ? '1' : '0');
  sendStatus();
  paintQueued(); pump();
};
$('sound').onchange = () => { prefs.sound = $('sound').checked; store.set('sound', prefs.sound ? '1' : '0'); if (prefs.sound) unlockAudio(); };

// 방마다: 이름, 들어온 사람, 초대·나가기 버튼
function paintPeople() {
  $('roomList').replaceChildren(...profile.rooms.map(r => {
    const c = conns.get(r.code);
    const sec = document.createElement('section');
    sec.className = 'proom';
    const head = document.createElement('div'); head.className = 'phead';
    const title = document.createElement('b'); title.textContent = roomTitle(r.code);
    const info = document.createElement('small');
    info.textContent = c?.online ? `${c.members.length}명` : '연결 중…';
    if (r.label) info.textContent += ` · ${r.code}`;
    const inv = document.createElement('button'); inv.type = 'button'; inv.className = 'mini'; inv.textContent = '초대';
    inv.onclick = () => invite(r.code);
    const out = document.createElement('button'); out.type = 'button'; out.className = 'mini out'; out.textContent = '나가기';
    out.onclick = () => leaveRoom(r.code);
    head.append(title, info, inv, out);
    const ul = document.createElement('ul'); ul.className = 'people';
    ul.append(...(c?.members || []).map(p => {
      const li = document.createElement('li');
      li.classList.toggle('dnd', !!p.dnd);
      li.append(p.name);
      if (p.id === c.me || p.dnd) {
        const sm = document.createElement('small');
        sm.textContent = [p.id === c.me ? '나' : '', p.dnd ? '🌙 방해 금지' : ''].filter(Boolean).join(' · ');
        li.append(sm);
      }
      return li;
    }));
    sec.append(head, ul);
    return sec;
  }));
  $('addRoom').hidden = profile.rooms.length >= MAX_ROOMS;
}

function leaveRoom(code) {
  if (!confirm(`${roomTitle(code)}에서 나갈까요?`)) return;
  pushOff(code);
  profile.rooms = profile.rooms.filter(r => r.code !== code);
  saveProfile();
  if (!profile.rooms.length) { syncRooms(); return showSetup(); }
  syncRooms();
  paintPeople();
}

// 아래쪽 보낼 방 + 받는 사람(귓속말)
let sendRoom = profile.rooms[0]?.code || '';
function paintTo() {
  if (!profile.rooms.some(r => r.code === sendRoom)) sendRoom = profile.rooms[0]?.code || '';
  const rs = $('roomSel');
  rs.replaceChildren(...profile.rooms.map(r => new Option(roomTitle(r.code), r.code)));
  rs.value = sendRoom;
  rs.hidden = !many();
  const c = conns.get(sendRoom);
  const sel = $('to'), keep = sel.value, others = (c?.members || []).filter(p => p.id !== c.me);
  sel.replaceChildren(new Option('모두에게', ''), ...others.map(p => new Option(`🤫 ${p.name}에게만 (귓속말)${p.dnd ? ' 🌙' : ''}`, p.id)));
  sel.value = others.some(p => p.id === keep) ? keep : '';
  sel.classList.toggle('whisper', !!sel.value);
  sel.hidden = !others.length;
  $('toRow').hidden = rs.hidden && sel.hidden;
}
$('to').onchange = () => $('to').classList.toggle('whisper', !!$('to').value);
$('roomSel').onchange = () => { sendRoom = $('roomSel').value; $('to').value = ''; paintTo(); paintRooms(); };

async function invite(code = sendRoom) {
  const url = `${location.origin}/#${code}`;
  const text = `mist 방에 들어와! 방 코드: ${code}`;
  try {
    if (navigator.share) { await navigator.share({ title: 'mist', text, url }); return; }
  } catch (err) { if (err?.name === 'AbortError') return; }
  try { await navigator.clipboard.writeText(`${text}\n${url}`); toast('초대 링크를 복사했어요'); }
  catch { toast(`방 코드: ${code}`); }
}
$('invite').onclick = () => invite();

/* ---------- 서버 연결: 방마다 하나씩 ---------- */
const conns = new Map();   // 방 코드 → { ws, online, me, members, pending, retry, retryTimer, historyWait }
let refSeq = 0;
const wsUrl = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`;

// 위쪽 방 버튼: 방 하나면 그 방 코드, 여러 개면 '방 3개'
function paintRooms() {
  const online = [...conns.values()].filter(c => c.online);
  document.body.classList.toggle('online', online.length > 0);
  $('roomCode').textContent = many() ? `방 ${profile.rooms.length}개` : (profile.rooms[0] ? labelOf(profile.rooms[0].code) : '');
  let text;
  if (!online.length) text = conns.size ? '연결 중…' : '';
  else if (many()) text = online.length === conns.size ? '연결됨' : `${online.length}개 연결됨`;
  else text = `연결됨 · ${online[0].members.length}명`;
  // 방해 금지 중엔 모아 둔 개수를 같이 보여줘요
  if (online.length && prefs.dnd) text += ` · 🌙${queue.length ? ` ${queue.length}개` : ''}`;
  $('status').textContent = text;
  $('invite').textContent = many() ? `${roomTitle(sendRoom)} 초대` : '친구 초대';
  paintTo();
  if (panelOpen()) paintPeople();
}
const paintQueued = paintRooms;

function syncRooms(restart = false) {
  for (const [code, c] of conns) if (restart || !profile.rooms.some(r => r.code === code)) closeConn(c);
  if (profile.name) for (const r of profile.rooms) if (!conns.has(r.code)) {
    const c = { code: r.code, ws: null, online: false, me: null, members: [], pending: new Map(), retry: 0, retryTimer: 0, historyWait: [] };
    conns.set(r.code, c);
    connect(c, true);
  }
  paintRooms();
}

function closeConn(c) {
  c.closed = true;
  clearTimeout(c.retryTimer);
  if (c.ws) { c.ws.onclose = c.ws.onmessage = c.ws.onerror = null; try { c.ws.close(); } catch {} c.ws = null; }
  for (const done of c.pending.values()) done({ ok: false, error: '방에서 나왔어요' });
  conns.delete(c.code);
}

function connect(c, now = false) {
  clearTimeout(c.retryTimer);
  if (c.closed) return;
  if (c.ws) { c.ws.onclose = c.ws.onmessage = c.ws.onerror = null; try { c.ws.close(); } catch {} c.ws = null; }
  c.online = false;
  if (!now) {
    const wait = Math.min(15000, 1000 * 2 ** c.retry++);
    c.retryTimer = setTimeout(() => connect(c, true), wait);
    return;
  }
  const ws = new WebSocket(wsUrl);
  c.ws = ws;
  ws.onopen = () => {
    c.retry = 0;
    ws.send(JSON.stringify({ type: 'join', room: c.code, name: profile.name, dnd: prefs.dnd, device }));
    ws.send(JSON.stringify({ type: 'status', dnd: prefs.dnd, away: document.hidden }));
    pushHello(c);
  };
  ws.onmessage = e => {
    let m; try { m = JSON.parse(e.data); } catch { return; }
    if (m.type === 'hello') c.me = typeof m.id === 'string' ? m.id : null;
    else if (m.type === 'room') {
      c.online = true;
      c.members = Array.isArray(m.members) ? m.members.filter(p => p && typeof p.id === 'string').map(p => ({ id: p.id, name: String(p.name || '').slice(0, 20), dnd: !!p.dnd })) : [];
      paintRooms();
    }
    else if (m.type === 'react') { if (!prefs.dnd && !document.hidden) showReaction({ ...m, label: many() ? labelOf(c.code) : '' }); }
    else if (m.type === 'ack') { const done = c.pending.get(m.ref); if (done) { c.pending.delete(m.ref); done(m); } }
    else if (m.type === 'doodle') receive({ ...m, room: c.code });
    else if (m.type === 'history') { const w = c.historyWait; c.historyWait = []; w.forEach(fn => fn(Array.isArray(m.items) ? m.items : [])); }
    else if (m.type === 'error') toast(`${roomTitle(c.code)}: ${String(m.error || '방에 들어가지 못했어요')}`, true);
  };
  ws.onclose = () => {
    if (c.ws !== ws) return;
    c.ws = null; c.online = false;
    for (const done of c.pending.values()) done({ ok: false, error: '연결이 끊겼어요. 다시 보내주세요' });
    c.pending.clear();
    paintRooms();
    if (!document.hidden) connect(c);
  };
  ws.onerror = () => {};
}
const isOpen = c => c?.ws?.readyState === WebSocket.OPEN;
const sendAll = msg => { for (const c of conns.values()) if (isOpen(c)) c.ws.send(JSON.stringify(msg)); };

// 휴대폰은 화면을 끄거나 다른 앱으로 가면 연결이 끊기곤 해요. 돌아오면 바로 다시 연결해요
document.addEventListener('visibilitychange', () => {
  sendStatus();   // 다른 앱을 보는 동안엔 서버가 알림을 보내 줘요
  if (document.hidden) return;
  for (const c of conns.values()) if (!c.ws || c.ws.readyState > WebSocket.OPEN) connect(c, true);
  pump();
});
addEventListener('online', () => { for (const c of conns.values()) if (!c.ws) connect(c, true); });

function sendToServer(code, payload) {
  const c = conns.get(code);
  if (!isOpen(c)) return Promise.resolve({ ok: false, error: '서버에 연결되어 있지 않아요' });
  const ref = ++refSeq;
  return new Promise(resolve => {
    const timer = setTimeout(() => { c.pending.delete(ref); resolve({ ok: false, error: '서버가 응답하지 않아요. 잠시 후 다시 보내주세요' }); }, SEND_TIMEOUT);
    c.pending.set(ref, r => { clearTimeout(timer); resolve(r); });
    c.ws.send(JSON.stringify({ type: 'doodle', ref, ...payload }));
  });
}

/* ---------- 휴대폰 알림 ---------- */
const standalone = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
let pushSub = null;
const b64ToBytes = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - s.length % 4) % 4)), ch => ch.charCodeAt(0));

function paintPush(note = '') {
  const box = $('push');
  box.checked = !!pushSub;
  let hint = '';
  if (!pushSupported()) hint = /iPhone|iPad/.test(navigator.userAgent) && !standalone()
    ? 'Safari에서 공유 → 홈 화면에 추가한 뒤, 그 mist에서 켜 주세요'
    : '이 브라우저는 알림을 못 받아요';
  else if (Notification.permission === 'denied') hint = '알림이 막혀 있어요. 휴대폰 설정에서 mist 알림을 허용해 주세요';
  else hint = pushSub ? '앱을 닫아 둬도 낙서가 오면 알려 줘요' : '앱을 닫아 둬도 낙서가 오면 알려 줘요';
  $('pushHint').textContent = note || hint;
  box.disabled = !pushSupported() || Notification.permission === 'denied';
}

async function pushReg() {
  return navigator.serviceWorker.register('/sw.js');
}

// 연결될 때마다 "이 휴대폰은 이 방 알림을 받아요"라고 서버에 다시 알려요 (서버가 다시 켜져도 이어지게)
function pushHello(c) {
  if (pushSub && isOpen(c)) c.ws.send(JSON.stringify({ type: 'push', sub: pushSub.toJSON(), label: labelOf(c.code) }));
}
function pushOff(code) {
  const c = conns.get(code);
  if (pushSub && isOpen(c)) c.ws.send(JSON.stringify({ type: 'push', off: true, sub: { endpoint: pushSub.endpoint } }));
}

$('push').onchange = async () => {
  const on = $('push').checked;
  $('push').disabled = true;
  try {
    if (on) {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') { pushSub = null; paintPush(); return; }
      const key = await fetch('/push-key').then(r => r.ok ? r.text() : null);
      if (!key) { pushSub = null; paintPush('서버에 알림 설정이 아직 없어요'); return; }
      const reg = await pushReg();
      await navigator.serviceWorker.ready;
      pushSub = await reg.pushManager.getSubscription() || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) });
      store.set('push', '1');
      for (const c of conns.values()) pushHello(c);
      toast('알림을 켰어요');
    } else {
      for (const r of profile.rooms) pushOff(r.code);
      await pushSub?.unsubscribe().catch(() => {});
      pushSub = null;
      store.set('push', '0');
      toast('알림을 껐어요');
    }
  } catch {
    pushSub = null;
    paintPush('알림을 켜지 못했어요. 잠시 후 다시 해 보세요');
    return;
  } finally { $('push').disabled = false; }
  paintPush();
};

// 전에 켜 뒀으면 그대로 이어 가요
async function restorePush() {
  if (!pushSupported()) return paintPush();
  try {
    if (store.get('push') === '1' && Notification.permission === 'granted') {
      const reg = await pushReg();
      pushSub = await reg.pushManager.getSubscription();
      for (const c of conns.values()) pushHello(c);
    }
  } catch { pushSub = null; }
  paintPush();
}

/* ---------- 지난 낙서 ---------- */
let histTab = '';
function fetchHistory(c) {
  return new Promise(resolve => {
    if (!isOpen(c)) return resolve([]);
    const t = setTimeout(() => resolve([]), 6000);
    c.historyWait.push(items => { clearTimeout(t); resolve(items); });
    if (c.historyWait.length === 1) c.ws.send(JSON.stringify({ type: 'history' }));
  });
}
function agoText(at) {
  const m = Math.floor((Date.now() - at) / 60000);
  if (m < 1) return '방금';
  if (m < 60) return `${m}분 전`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}시간 전` : `${Math.floor(h / 24)}일 전`;
}
function thumb(strokes, aspect) {
  const TW = 300, TH = 225;
  const cv = document.createElement('canvas');
  cv.width = TW; cv.height = TH; cv.className = 'thumb';
  const g = cv.getContext('2d');
  const VW = aspect * 1000, VH = 1000;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, wMax = 0;
  for (const s of strokes) {
    wMax = Math.max(wMax, s.w / 1000 * VW);
    for (let i = 0; i < s.p.length; i += 2) {
      const x = s.p[i] * VW, y = s.p[i + 1] * VH;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
    }
  }
  const pad = wMax + 20;
  x0 -= pad; y0 -= pad; x1 += pad; y1 += pad;
  const k = Math.min(TW / (x1 - x0), TH / (y1 - y0), 1.2);
  const r = { x: (TW - (x1 - x0) * k) / 2 - x0 * k, y: (TH - (y1 - y0) * k) / 2 - y0 * k, w: VW * k, h: VH * k };
  for (const s of strokes) drawStroke(g, s, r);
  return cv;
}
async function openHistory() {
  togglePanel(false);
  document.body.classList.add('history');
  $('histGrid').replaceChildren(Object.assign(document.createElement('p'), { className: 'hmsg', textContent: '불러오는 중…' }));
  const rooms = await Promise.all(profile.rooms.map(async r => ({ code: r.code, online: isOpen(conns.get(r.code)), items: await fetchHistory(conns.get(r.code)) })));
  if (histTab && !rooms.some(r => r.code === histTab)) histTab = '';
  const paint = () => {
    $('histTabs').hidden = !many();
    $('histTabs').replaceChildren(...[{ code: '' }, ...rooms].map(r => {
      const b = document.createElement('button');
      b.type = 'button'; b.textContent = r.code ? roomTitle(r.code) : '전체';
      b.setAttribute('aria-pressed', histTab === r.code);
      b.onclick = () => { histTab = r.code; paint(); };
      return b;
    }));
    const items = rooms.filter(r => !histTab || r.code === histTab)
      .flatMap(r => r.items.map(it => ({ ...it, room: r.code })))
      .filter(it => typeof it.d === 'string' && typeof it.at === 'number')
      .sort((a, b) => b.at - a.at);
    const cards = [];
    for (const it of items) {
      let pic;
      if (it.d.startsWith('data:')) {
        if (!PHOTO_RE.test(it.d)) continue;
        pic = new Image(); pic.className = 'thumb'; pic.src = it.d; pic.alt = '';
      } else {
        const strokes = decode(it.d);
        if (!strokes || !(it.aspect >= 0.25 && it.aspect <= 4)) continue;
        pic = thumb(strokes, it.aspect);
      }
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'card';
      const meta = document.createElement('span'); meta.className = 'meta';
      const who = document.createElement('b'); who.textContent = String(it.name || '누군가').slice(0, 20);
      const when = document.createElement('small'); when.textContent = (many() ? `${roomTitle(it.room)} · ` : '') + agoText(it.at);
      meta.append(who, when);
      b.append(pic, meta);
      b.onclick = () => { closeHistory(); receive({ ...it, replay: true }); };
      cards.push(b);
    }
    const msg = rooms.every(r => !r.online) ? '서버에 연결되어 있지 않아요' : '아직 지난 낙서가 없어요';
    $('histGrid').replaceChildren(...(cards.length ? cards : [Object.assign(document.createElement('p'), { className: 'hmsg', textContent: msg })]));
  };
  paint();
}
const closeHistory = () => document.body.classList.remove('history');
$('historyBtn').onclick = openHistory;
$('histClose').onclick = closeHistory;

/* ---------- 낙서 그리기 공통 ---------- */
function drawStroke(g, s, r, n = s.p.length / 2) {
  const p = s.p, k = Math.min(n, p.length / 2) * 2;
  if (k < 2) return;
  g.strokeStyle = g.fillStyle = s.c;
  g.lineWidth = Math.max(1.5, s.w / 1000 * r.w);
  g.lineCap = g.lineJoin = 'round';
  g.shadowColor = '#0000002e'; g.shadowBlur = 2;   // 흰색 펜도 보이게 살짝 그림자
  const X = i => r.x + p[i] * r.w, Y = i => r.y + p[i + 1] * r.h;
  if (k === 2) { g.beginPath(); g.arc(X(0), Y(0), g.lineWidth / 2, 0, Math.PI * 2); g.fill(); return; }
  g.beginPath(); g.moveTo(X(0), Y(0));
  for (let i = 2; i < k - 2; i += 2) g.quadraticCurveTo(X(i), Y(i), (X(i) + X(i + 2)) / 2, (Y(i) + Y(i + 2)) / 2);
  g.lineTo(X(k - 2), Y(k - 2));
  g.stroke();
}

const encode = strokes => JSON.stringify(strokes.map(s => [s.c, s.w, s.p.map(v => Math.round(v * PREC))]));

// 받은 데이터는 믿지 않고 형식을 하나하나 확인해요
function decode(d) {
  let raw;
  try { raw = JSON.parse(d); } catch { return null; }
  if (!Array.isArray(raw) || !raw.length || raw.length > 2000) return null;
  const out = [];
  for (const s of raw) {
    if (!Array.isArray(s) || s.length !== 3) return null;
    const [c, w, p] = s;
    if (typeof c !== 'string' || !HEX_RE.test(c)) return null;
    if (typeof w !== 'number' || !(w > 0 && w <= 50)) return null;
    if (!Array.isArray(p) || !p.length || p.length % 2) return null;
    if (!p.every(v => typeof v === 'number' && v >= 0 && v <= PREC)) return null;
    out.push({ c, w, p: p.map(v => v / PREC) });
  }
  return out;
}

function sizeCanvas(cv, w, h) {
  const dpr = Math.min(3, devicePixelRatio || 1);
  cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
  cv.getContext('2d').setTransform(dpr, 0, 0, dpr, 0, 0);
}

/* ---------- 받은 낙서: 하나씩 차례로 ---------- */
const playCv = $('play'), pg = playCv.getContext('2d'), label = $('from');
const queue = [];
let busy = false;

function receive(m) {
  const name = String(m?.name || '누군가').slice(0, 20);
  const base = { id: typeof m?.id === 'string' ? m.id : null, name, whisper: !!m?.whisper,
    room: String(m?.room || ''), label: many() ? labelOf(m?.room) : '', replay: !!m?.replay };
  if (typeof m?.d === 'string' && m.d.startsWith('data:')) {
    if (!PHOTO_RE.test(m.d)) return;
    queue.push({ ...base, photo: m.d });
  } else {
    const strokes = decode(m?.d), aspect = Number(m?.aspect);
    if (!strokes || !(aspect >= 0.25 && aspect <= 4)) return;
    queue.push({ ...base, strokes, aspect });
  }
  // 지난 낙서 다시 보기는 줄 맨 앞에 끼워서 바로 보여줘요 (방해 금지 중이어도)
  if (base.replay) queue.unshift(queue.pop());
  if (queue.length > MAX_QUEUE) queue.splice(Math.max(0, queue.findIndex(q => !q.replay)), 1);
  paintQueued();
  pump();
}

/* ---------- 도착 소리: 칙~ 스프레이 소리 ---------- */
let audio = null;
// 아이폰은 화면을 한 번 만진 뒤에야 소리를 낼 수 있어요
function unlockAudio() {
  try { audio ||= new (window.AudioContext || window.webkitAudioContext)(); if (audio.state === 'suspended') audio.resume(); } catch {}
}
document.addEventListener('pointerdown', unlockAudio, { passive: true });
function spray() {
  if (!prefs.sound || !audio || audio.state !== 'running') return;
  try {
    const t = audio.currentTime, dur = 0.42;
    const buf = audio.createBuffer(1, Math.ceil(audio.sampleRate * dur), audio.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < ch.length; i++) ch[i] = Math.random() * 2 - 1;
    const src = audio.createBufferSource(); src.buffer = buf;
    const bp = audio.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 0.9;
    bp.frequency.setValueAtTime(5200, t); bp.frequency.exponentialRampToValueAtTime(2600, t + dur);
    const g = audio.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.22, t + 0.03);
    g.gain.setValueAtTime(0.22, t + 0.12);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(bp).connect(g).connect(audio.destination);
    src.start(t); src.stop(t + dur);
  } catch {}
}

/* ---------- 리액션 ---------- */
let current = null;
$('reacts').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b || !current?.id || $('reacts').classList.contains('sent')) return;
  const c = conns.get(current.room);
  if (isOpen(c)) c.ws.send(JSON.stringify({ type: 'react', id: current.id, emoji: b.dataset.e }));
  b.classList.add('picked'); $('reacts').classList.add('sent');
});
function showReaction(r) {
  if (!['❤️', '😂', '👍', '😮'].includes(r?.emoji)) return;
  const el = document.createElement('div');
  el.className = 'bubble';
  const e = document.createElement('b'); e.textContent = r.emoji;
  const n = document.createElement('span'); n.textContent = (r.label ? `[${r.label}] ` : '') + String(r.name || '').slice(0, 20);
  el.append(e, n);
  el.style.left = `${5 + Math.random() * 55}%`;
  el.style.setProperty('--drift', `${Math.round(Math.random() * 60 - 30)}px`);
  $('reactsIn').append(el);
  navigator.vibrate?.(15);
  setTimeout(() => el.remove(), 3400);
}

async function pump() {
  // 다른 앱을 보고 있거나 방해 금지 중이면 모아 뒀다가 나중에 보여줘요
  if (busy || document.hidden) return;
  busy = true;
  try {
    while (queue.length && !document.hidden && (!prefs.dnd || queue[0].replay)) {
      const item = queue.shift();
      paintQueued();
      if (!item.replay) { navigator.vibrate?.(25); spray(); }
      document.body.classList.add('playing');
      await (item.photo ? playPhoto(item) : play(item));
      document.body.classList.remove('playing');
      current = null; label.classList.remove('on');
      if (queue.length) await sleep(GAP_MS);
    }
  } finally { busy = false; }
}

function fitRect(aspect, W, H) {
  const pad = 16;
  let w = W - pad * 2, h = w / aspect;
  if (h > H - pad * 2) { h = H - pad * 2; w = h * aspect; }
  return { x: (W - w) / 2, y: (H - h) / 2, w, h };
}

function timeline(strokes, r) {
  const items = strokes.map(s => {
    const cum = [0];
    for (let i = 2; i < s.p.length; i += 2) {
      cum.push(cum[cum.length - 1] + Math.hypot((s.p[i] - s.p[i - 2]) * r.w, (s.p[i + 1] - s.p[i - 1]) * r.h));
    }
    return { s, cum, len: cum[cum.length - 1], dur: Math.max(60, cum[cum.length - 1] / PEN_SPEED) };
  });
  const total = items.reduce((n, it) => n + it.dur, 0) + STROKE_PAUSE * Math.max(0, items.length - 1);
  const k = total > MAX_DRAW_MS ? MAX_DRAW_MS / total : 1;
  let clock = 0;
  for (const it of items) { it.dur *= k; it.start = clock; clock += it.dur + STROKE_PAUSE * k; }
  return { plan: items, drawMs: Math.max(0, clock - STROKE_PAUSE * k) };
}

function pointsAt(it, t) {
  const n = it.cum.length;
  if (t >= it.start + it.dur) return n;
  const target = it.len * (t - it.start) / it.dur;
  let i = 1;
  while (i < n && it.cum[i] <= target) i++;
  return i;
}

function placeLabel(m, x, y) {
  current = m;
  const where = m.label ? `[${m.label}] ` : '';
  $('fromName').textContent = (m.whisper ? `${where}🤫 ${m.name} · 귓속말` : `${where}${m.name}`) + (m.replay ? ' · 다시 보기' : '');
  label.classList.toggle('whisper', !!m.whisper);
  label.classList.toggle('noid', !m.id);
  $('reacts').classList.remove('sent');
  $('reacts').querySelectorAll('button').forEach(b => b.classList.remove('picked'));
  label.classList.add('on');
  const lx = Math.max(10, Math.min(innerWidth - label.offsetWidth - 10, x));
  const ly = Math.max(50, y - label.offsetHeight - 10);   // 위쪽 노치·상태 표시줄은 피해요
  label.style.transform = `translate(${lx}px, ${ly}px)`;
}

async function play(m) {
  const W = innerWidth, H = innerHeight;
  sizeCanvas(playCv, W, H);
  const r = fitRect(m.aspect, W, H);
  const { plan, drawMs } = timeline(m.strokes, r);
  const showMs = drawMs + HOLD_MS;
  let minX = 1, minY = 1;
  for (const s of m.strokes) for (let i = 0; i < s.p.length; i += 2) { minX = Math.min(minX, s.p[i]); minY = Math.min(minY, s.p[i + 1]); }
  placeLabel(m, r.x + minX * r.w, r.y + minY * r.h);

  const start = performance.now();
  let drawnAll = false, running = true;
  const frame = now => {
    if (!running) return;
    const t = now - start;
    if (!drawnAll) {
      pg.clearRect(0, 0, W, H);
      for (const it of plan) { if (t <= it.start) break; drawStroke(pg, it.s, r, pointsAt(it, t)); }
      drawnAll = t >= drawMs;
    }
    const o = t > showMs - FADE_MS ? Math.max(0, (showMs - t) / FADE_MS) : 1;
    playCv.style.opacity = label.style.opacity = o;
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  await sleep(showMs);
  running = false;
  pg.clearRect(0, 0, W, H);
  playCv.style.opacity = label.style.opacity = 0;
}

async function playPhoto(m) {
  const img = $('photoShow');
  img.src = m.photo;
  try { await img.decode(); } catch { img.removeAttribute('src'); return; }
  img.style.transition = 'none'; img.style.opacity = 0; img.style.display = 'block';
  await nextFrame();
  const x = (innerWidth - img.offsetWidth) / 2, y = (innerHeight - img.offsetHeight) / 2;
  img.style.transform = `translate(${x}px, ${y}px) scale(.9)`;
  placeLabel(m, x, y);
  await nextFrame();
  img.style.transition = 'opacity .2s, transform .4s cubic-bezier(.2, 1.5, .4, 1)';
  img.style.transform = `translate(${x}px, ${y}px) scale(1)`;
  img.style.opacity = label.style.opacity = 1;
  await sleep(PHOTO_HOLD_MS - FADE_MS);
  img.style.transition = label.style.transition = `opacity ${FADE_MS}ms`;
  img.style.opacity = label.style.opacity = 0;
  await sleep(FADE_MS);
  img.style.display = 'none'; img.removeAttribute('src');
  label.style.transition = '';
}

/* ---------- 내 낙서 그리기 ---------- */
const board = $('board'), drawCv = $('draw'), dg = drawCv.getContext('2d');
let BW = 1, BH = 1;
let color = (store.get('color') || COLORS[0]).toLowerCase();
if (!HEX_RE.test(color)) color = COLORS[0];
let sizeIx = Math.min(SIZES.length - 1, Math.max(0, +(store.get('size') ?? 1) || 0));
let strokes = [], live = null, sending = false, photo = null, rafPending = false;

function sizeBoard() {
  const b = board.getBoundingClientRect();
  if (!b.width || !b.height) return;
  BW = b.width; BH = b.height;
  sizeCanvas(drawCv, BW, BH);
  redraw();
}
addEventListener('resize', sizeBoard);

$('colors').prepend(...COLORS.map(c => {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'sw'; b.dataset.c = c; b.style.background = c;
  b.setAttribute('aria-label', '색상');
  return b;
}));

function paintTools() {
  document.querySelectorAll('#colors button.sw').forEach(b => b.setAttribute('aria-pressed', b.dataset.c === color));
  const custom = !COLORS.includes(color);
  $('more').classList.toggle('custom', custom);
  $('more').style.setProperty('--custom', color);
  $('more').setAttribute('aria-pressed', custom);
  $('picker').value = color;
  const i = $('size').firstElementChild, d = [7, 12, 20][sizeIx];
  i.style.width = i.style.height = d + 'px';
}
function setColor(c) { color = c.toLowerCase(); store.set('color', color); paintTools(); }
$('colors').onclick = e => { const b = e.target.closest('button.sw'); if (b) setColor(b.dataset.c); };
$('picker').oninput = e => { if (HEX_RE.test(e.target.value)) setColor(e.target.value); };
$('size').onclick = () => { sizeIx = (sizeIx + 1) % SIZES.length; store.set('size', sizeIx); paintTools(); };

const full = () => ({ x: 0, y: 0, w: BW, h: BH });
function redraw() {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => {
    rafPending = false;
    dg.clearRect(0, 0, BW, BH);
    strokes.forEach(s => drawStroke(dg, s, full()));
    if (live) drawStroke(dg, live, full());
    const has = !!(strokes.length || live || photo);
    document.body.classList.toggle('has-ink', !!(strokes.length || live));
    $('sendBtn').disabled = sending || !(strokes.length || photo);
    $('undo').disabled = $('wipe').disabled = !has;
  });
}

let msgTimer = 0;
function toast(t, error = false) {
  clearTimeout(msgTimer);
  $('msg').textContent = t;
  $('msg').classList.toggle('error', error);
  if (t) msgTimer = setTimeout(() => { $('msg').textContent = ''; }, error ? 4000 : 2200);
}

const pt = e => {
  const b = drawCv.getBoundingClientRect();
  return [Math.min(1, Math.max(0, (e.clientX - b.left) / BW)), Math.min(1, Math.max(0, (e.clientY - b.top) / BH))];
};
let activePointer = null;
drawCv.addEventListener('pointerdown', e => {
  if (photo || activePointer !== null || e.button > 0) return;   // 손가락 하나로만 그려요
  e.preventDefault();
  activePointer = e.pointerId;
  try { drawCv.setPointerCapture(e.pointerId); } catch { /* 이미 손을 뗀 경우 */ }
  live = { p: pt(e), c: color, w: SIZES[sizeIx] };
  redraw();
});
drawCv.addEventListener('pointermove', e => {
  if (!live || e.pointerId !== activePointer) return;
  const evs = e.getCoalescedEvents?.() || [];
  for (const ev of (evs.length ? evs : [e])) {
    const [x, y] = pt(ev), n = live.p.length;
    if (Math.abs(x - live.p[n - 2]) * BW + Math.abs(y - live.p[n - 1]) * BH < 2) continue;
    live.p.push(x, y);
  }
  redraw();
});
const endStroke = e => {
  if (e && e.pointerId !== activePointer) return;
  activePointer = null;
  if (live) { strokes.push(live); live = null; redraw(); }
};
drawCv.addEventListener('pointerup', endStroke);
drawCv.addEventListener('pointercancel', endStroke);

$('undo').onclick = () => { if (photo) clearPhoto(); else strokes.pop(); redraw(); };
$('wipe').onclick = () => { clearPhoto(); strokes = []; redraw(); };

/* ---------- 사진 ---------- */
function compressPhoto(img) {
  const cv = document.createElement('canvas'), g = cv.getContext('2d');
  const nw = img.naturalWidth, nh = img.naturalHeight;
  for (const max of [1600, 1280, 960, 720]) {
    const k = Math.min(1, max / Math.max(nw, nh));
    cv.width = Math.max(1, Math.round(nw * k)); cv.height = Math.max(1, Math.round(nh * k));
    g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height);
    g.drawImage(img, 0, 0, cv.width, cv.height);
    for (const q of [0.85, 0.72, 0.6]) {
      const d = cv.toDataURL('image/jpeg', q);
      if (d.length <= PHOTO_MAX) return { d, aspect: Math.min(4, Math.max(0.25, cv.width / cv.height)) };
    }
  }
  return null;
}

$('photoInput').onchange = async e => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  if (file.size > 40 * 1024 * 1024) return toast('사진 파일이 너무 커요 (40MB까지)', true);
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.src = url;
  try { await img.decode(); } catch { URL.revokeObjectURL(url); return toast('이 사진은 열 수 없어요', true); }
  const enc = compressPhoto(img);
  URL.revokeObjectURL(url);
  if (!enc) return toast('사진이 너무 커요', true);
  photo = enc; strokes = []; live = null;
  $('photoPreview').src = enc.d;
  document.body.classList.add('has-photo');
  toast('사진만 보내져요. 보내기를 누르세요');
  redraw();
};
function clearPhoto() {
  photo = null;
  $('photoPreview').removeAttribute('src');
  document.body.classList.remove('has-photo');
}

/* ---------- 보내기 ---------- */
$('sendBtn').onclick = async () => {
  if (sending || !(strokes.length || photo)) return;
  endStroke();
  const payload = { ...(photo ? photo : { d: encode(strokes), aspect: Math.min(4, Math.max(0.25, BW / BH)) }), to: $('to').value || undefined };
  if (payload.d.length > 1000000) return toast('낙서가 너무 커요. 조금 지우고 보내 주세요', true);
  sending = true; redraw();
  const res = await sendToServer(sendRoom, payload);
  sending = false;
  if (!res?.ok) { toast(res?.error || '보내지 못했어요', true); redraw(); return; }
  drawCv.style.transition = $('photoPreview').style.transition = 'opacity .45s';
  drawCv.style.opacity = $('photoPreview').style.opacity = 0;
  toast($('to').value ? '귓속말 보냈어요 🤫' : many() ? `${roomTitle(sendRoom)}에 보냈어요!` : '보냈어요!');
  $('to').value = ''; $('to').classList.remove('whisper');
  await sleep(450);
  strokes = []; clearPhoto(); redraw();
  drawCv.style.transition = $('photoPreview').style.transition = '';
  drawCv.style.opacity = $('photoPreview').style.opacity = 1;
};

/* ---------- 시작 ---------- */
if (profile.name && profile.rooms.length) {
  showMain(); syncRooms();
  if (linkRoom && !profile.rooms.some(r => r.code === linkRoom)) showSetup('', linkRoom);
} else showSetup('', linkRoom);
restorePush();
addEventListener('hashchange', () => {
  const code = decodeURIComponent(location.hash.slice(1)).toUpperCase();
  if (!ROOM_RE.test(code)) return;
  history.replaceState(null, '', location.pathname);
  if (!profile.rooms.some(r => r.code === code)) showSetup('', code);
});
}
