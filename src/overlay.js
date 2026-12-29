{
const api = window.mist;
const $ = id => document.getElementById(id);

const COLORS = ['#111111', '#ffffff', '#ff3b30', '#ffcc00', '#34c759', '#0a84ff', '#af52de'];
const SIZES = [3, 7, 14];          // 펜 굵기: 화면 너비의 1/1000 단위
const PREC = 10000;                // 좌표를 0~10000 정수로 저장
const PEN_SPEED = 0.6;             // 받은 낙서가 그려지는 펜 속도 (px/ms, 0.6 = 1초에 600px)
const STROKE_PAUSE = 150;          // 획과 획 사이에 펜을 떼는 시간
const MAX_DRAW_MS = 6000;          // 아무리 긴 낙서도 이 안에 다 그려요
const HOLD_MS = 6000;              // 다 그려진 뒤 떠 있는 시간 (사라지는 시간 포함)
const FADE_MS = 700;               // 사라지는 시간
const GAP_MS = 3000;               // 겹쳐 온 다음 낙서까지 쉬는 시간
const MAX_QUEUE = 30;
const PHOTO_HOLD_MS = 6000;        // 받은 사진이 떠 있는 시간 (사라지는 시간 포함)
const PHOTO_MAX = 900000;          // 보내는 사진 데이터 최대 길이 (서버 한도 1,000,000보다 조금 작게)
const PHOTO_RE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

const sleep = ms => new Promise(r => setTimeout(r, ms));
const nextFrame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));

/* ---------- 공용: 캔버스 크기와 획 그리기 ---------- */
let W = innerWidth, H = innerHeight;

function sizeCanvas(cv) {
  const dpr = devicePixelRatio || 1;
  cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
  cv.getContext('2d').setTransform(dpr, 0, 0, dpr, 0, 0);
}

// 보낸 사람 화면 비율(aspect)을 유지하면서 내 화면에 맞게 줄여서 가운데 놓아요
function fitRect(aspect) {
  let w = W, h = W / aspect;
  if (h > H) { h = H; w = H * aspect; }
  return { x: (W - w) / 2, y: (H - h) / 2, w, h };
}

// n: 이 획에서 그릴 점 개수 (애니메이션용)
function drawStroke(g, s, r, n = s.p.length / 2) {
  const p = s.p, k = Math.min(n, p.length / 2) * 2;
  if (k < 2) return;
  g.strokeStyle = g.fillStyle = s.c;
  g.lineWidth = Math.max(1.5, s.w / 1000 * r.w);
  g.lineCap = g.lineJoin = 'round';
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
    if (typeof c !== 'string' || !/^#[0-9a-f]{6}$/i.test(c)) return null;
    if (typeof w !== 'number' || !(w > 0 && w <= 50)) return null;
    if (!Array.isArray(p) || !p.length || p.length % 2) return null;
    if (!p.every(v => typeof v === 'number' && v >= 0 && v <= PREC)) return null;
    out.push({ c, w, p: p.map(v => v / PREC) });
  }
  return out;
}

addEventListener('resize', () => {
  W = innerWidth; H = innerHeight;
  sizeCanvas(drawCv); redraw();
});

/* ---------- 받은 낙서: 순서대로 하나씩 ---------- */
const playCv = $('play'), pg = playCv.getContext('2d'), label = $('from');
const queue = [];
let busy = false;
let prefs = { dnd: false, sound: true };
let roomsInfo = [];   // 들어가 있는 방들 [{ code, label, me, list: [{ id, name, dnd }] }]

api.getPrefs().then(p => { if (p) prefs = { dnd: !!p.dnd, sound: !!p.sound }; });
api.onPrefs(p => { prefs = { dnd: !!p?.dnd, sound: !!p?.sound }; reportQueue(); pump(); });
api.onMembers(m => { roomsInfo = Array.isArray(m?.rooms) ? m.rooms : []; paintTo(); });

// 방해 금지 중엔 모아 둔 개수를 메뉴 막대에 알려요
const reportQueue = () => api.queueCount(prefs.dnd ? queue.filter(q => !q.replay).length : 0);

api.onDoodle(m => {
  const name = String(m?.name || '누군가').slice(0, 20);
  const base = { id: typeof m?.id === 'string' ? m.id : null, name, whisper: !!m?.whisper,
    room: String(m?.room || ''), label: String(m?.label || '').slice(0, 12), replay: !!m?.replay };
  if (typeof m?.d === 'string' && m.d.startsWith('data:')) {
    if (!PHOTO_RE.test(m.d)) return;
    queue.push({ ...base, photo: m.d });
  } else {
    const strokes = decode(m?.d);
    const aspect = Number(m?.aspect);
    if (!strokes || !(aspect >= 0.25 && aspect <= 4)) return;
    queue.push({ ...base, strokes, aspect });
  }
  // 지난 낙서 다시 보기는 줄 맨 앞에 끼워서 바로 보여줘요 (방해 금지 중이어도)
  if (base.replay) queue.unshift(queue.pop());
  if (queue.length > MAX_QUEUE) queue.splice(Math.max(0, queue.findIndex(q => !q.replay)), 1);   // 넘치면 가장 오래된 것부터
  reportQueue();
  pump();
});

/* ---------- 도착 소리: 스프레이를 칙~ 뿌리는 소리 (파일 없이 그때그때 만들어요) ---------- */
let audio = null;
function spray() {
  if (!prefs.sound) return;
  try {
    audio ||= new AudioContext();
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
  } catch { /* 소리가 안 나도 괜찮아요 */ }
}

/* ---------- 이름표 + 리액션 버튼 ---------- */
let current = null;   // 지금 화면에 떠 있는 낙서 (리액션을 보낼 대상)
function setLabel(m) {
  current = m;
  const where = m.label ? `[${m.label}] ` : '';
  $('fromName').textContent = (m.whisper ? `${where}🤫 ${m.name} · 귓속말` : `${where}${m.name}`) + (m.replay ? ' · 다시 보기' : '');
  label.classList.toggle('whisper', !!m.whisper);
  $('reacts').classList.remove('sent');
  $('reacts').querySelectorAll('button').forEach(b => b.classList.remove('picked'));
  document.body.classList.toggle('no-reacts', !m.id);
  label.classList.add('on');
}
function clearLabel() {
  current = null;
  label.classList.remove('on');
  api.mouseCapture(false);
}
$('reacts').addEventListener('mouseenter', () => { if (current && !isDrawing) api.mouseCapture(true); });
$('reacts').addEventListener('mouseleave', () => { if (!isDrawing) api.mouseCapture(false); });
$('reacts').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b || !current?.id || $('reacts').classList.contains('sent')) return;
  api.react(current.room, current.id, b.dataset.e);
  b.classList.add('picked');
  $('reacts').classList.add('sent');
  api.mouseCapture(false);
});

// 친구가 내 낙서에 보낸 리액션
api.onReact(r => {
  if (!['❤️', '😂', '👍', '😮'].includes(r?.emoji)) return;
  const el = document.createElement('div');
  el.className = 'bubble';
  const e = document.createElement('b'); e.textContent = r.emoji;
  const n = document.createElement('span'); n.textContent = (r.label ? `[${String(r.label).slice(0, 12)}] ` : '') + String(r.name || '').slice(0, 20);
  el.append(e, n);
  el.style.left = `${10 + Math.random() * 70}%`;
  el.style.setProperty('--drift', `${Math.round(Math.random() * 80 - 40)}px`);
  $('reactsIn').append(el);
  setTimeout(() => el.remove(), 3400);
});

async function pump() {
  if (busy) return;
  busy = true;
  try {
    while (queue.length && (!prefs.dnd || queue[0].replay)) {
      const item = queue.shift();
      reportQueue();
      if (!item.replay) spray();
      await (item.photo ? playPhoto(item) : play(item));
      clearLabel();
      // 떠 있는 동안 다른 낙서가 왔으면, 사라지고 3초 뒤에 다음 걸 보여줘요
      if (queue.length) await sleep(GAP_MS);
    }
  } finally { busy = false; }
}

// 받은 낙서를 펜으로 그리듯 재생하는 시간표: 획마다 길이만큼 시간을 쓰고, 획 사이엔 잠깐 쉬어요
function timeline(strokes, r) {
  const items = strokes.map(s => {
    const cum = [0];   // 각 점까지 누적 길이(px)
    for (let i = 2; i < s.p.length; i += 2) {
      cum.push(cum[cum.length - 1] + Math.hypot((s.p[i] - s.p[i - 2]) * r.w, (s.p[i + 1] - s.p[i - 1]) * r.h));
    }
    return { s, cum, len: cum[cum.length - 1], dur: Math.max(60, cum[cum.length - 1] / PEN_SPEED) };
  });
  let total = items.reduce((n, it) => n + it.dur, 0) + STROKE_PAUSE * Math.max(0, items.length - 1);
  const k = total > MAX_DRAW_MS ? MAX_DRAW_MS / total : 1;   // 너무 길면 전체를 빠르게
  let clock = 0;
  for (const it of items) {
    it.dur *= k;
    it.start = clock;
    clock += it.dur + STROKE_PAUSE * k;
  }
  return { plan: items, drawMs: Math.max(0, clock - STROKE_PAUSE * k) };
}

// t 시점에 이 획에서 몇 번째 점까지 그려져 있어야 하는지
function pointsAt(it, t) {
  const n = it.cum.length;
  if (t >= it.start + it.dur) return n;
  const target = it.len * (t - it.start) / it.dur;
  let i = 1;
  while (i < n && it.cum[i] <= target) i++;
  return i;
}

async function play(m) {
  await api.prepareShow();      // 마우스가 있는 모니터로 옮겨요
  await nextFrame();
  W = innerWidth; H = innerHeight;
  sizeCanvas(playCv);
  const r = fitRect(m.aspect);
  const { plan, drawMs } = timeline(m.strokes, r);
  const showMs = drawMs + HOLD_MS;

  // 이름표는 낙서 왼쪽 위에 붙여요
  let minX = 1, minY = 1;
  for (const s of m.strokes) for (let i = 0; i < s.p.length; i += 2) { minX = Math.min(minX, s.p[i]); minY = Math.min(minY, s.p[i + 1]); }
  setLabel(m);
  const lx = Math.max(8, Math.min(W - label.offsetWidth - 8, r.x + minX * r.w));
  const ly = Math.max(8, r.y + minY * r.h - label.offsetHeight - 10);
  label.style.transform = `translate(${lx}px, ${ly}px)`;

  const start = performance.now();
  let drawnAll = false;
  const frame = now => {
    const t = now - start;
    if (t >= showMs) return;
    if (!drawnAll) {
      pg.clearRect(0, 0, W, H);
      for (const it of plan) {
        if (t <= it.start) break;
        drawStroke(pg, it.s, r, pointsAt(it, t));
      }
      drawnAll = t >= drawMs;
    }
    const o = t > showMs - FADE_MS ? Math.max(0, (showMs - t) / FADE_MS) : 1;
    playCv.style.opacity = label.style.opacity = o;
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);

  await sleep(showMs);         // 화면이 멈춰 있어도 시간은 정확히 지켜요
  pg.clearRect(0, 0, W, H);
  playCv.style.opacity = label.style.opacity = 0;
}

// 받은 사진: 화면 가운데에 톡 튀어나왔다가 사라져요
async function playPhoto(m) {
  const img = $('photoShow');
  img.src = m.photo;
  try { await img.decode(); } catch { img.removeAttribute('src'); return; }
  await api.prepareShow();
  await nextFrame();
  W = innerWidth; H = innerHeight;
  img.style.transition = 'none'; img.style.opacity = 0; img.style.display = 'block';
  const x = (W - img.offsetWidth) / 2, y = (H - img.offsetHeight) / 2;
  img.style.transform = `translate(${x}px, ${y}px) scale(.9)`;
  setLabel(m);
  label.style.transform = `translate(${Math.max(8, x)}px, ${Math.max(8, y - label.offsetHeight - 10)}px)`;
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

/* ---------- 그리기 ---------- */
const drawCv = $('draw'), dg = drawCv.getContext('2d');
const HEX_RE = /^#[0-9a-f]{6}$/i;
let color = localStorage.getItem('color') || COLORS[0];
if (!HEX_RE.test(color)) color = COLORS[0];
color = color.toLowerCase();
let sizeIx = Math.min(SIZES.length - 1, Math.max(0, +(localStorage.getItem('size') ?? 1) || 0));
let strokes = [], live = null, isDrawing = false, fadeToken = 0, sending = false;
let photo = null;   // 보낼 사진 { d, aspect } — 사진이 있으면 낙서 대신 사진만 보내요

$('sendKey').textContent = api.platform === 'darwin' ? '⌘↵' : 'Ctrl+↵';
$('colors').append(...COLORS.map(c => {
  const b = document.createElement('button');
  b.className = 'sw'; b.dataset.c = c; b.title = '색상'; b.style.background = c;
  return b;
}));

function paintTools() {
  document.querySelectorAll('#colors .sw').forEach(b => b.setAttribute('aria-pressed', b.dataset.c === color));
  const custom = !COLORS.includes(color);
  $('more').classList.toggle('custom', custom);
  $('more').style.setProperty('--custom', color);
  $('more').setAttribute('aria-pressed', custom);
  const i = $('size').firstElementChild, d = [5, 10, 18][sizeIx];
  i.style.width = i.style.height = d + 'px';
}
$('colors').onclick = e => {
  const b = e.target.closest('.sw'); if (!b) return;
  setColor(b.dataset.c); closePicker();
};
function setColor(c) { color = c.toLowerCase(); localStorage.setItem('color', color); paintTools(); }
$('size').onclick = () => { sizeIx = (sizeIx + 1) % SIZES.length; localStorage.setItem('size', sizeIx); paintTools(); };
paintTools();

/* ---------- 색 고르기 (네모 + 세로 색상 막대) ---------- */
const svCv = $('sv'), hueCv = $('hue');
let hsv = { h: 0, s: 0, v: 0 };
const PAL_MAX = 16;   // 최근 색 줄에 남겨 두는 개수 (한 줄에 8개씩 두 줄)
let recent = (() => { try { return JSON.parse(localStorage.getItem('recent')) || []; } catch { return []; } })().filter(c => HEX_RE.test(c)).slice(0, PAL_MAX);
let palEditing = false, palSel = -1, palDrag = -1;

function hsvToHex({ h, s, v }) {
  const f = n => { const k = (n + h / 60) % 6; return Math.round((v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255); };
  return '#' + [f(5), f(3), f(1)].map(x => x.toString(16).padStart(2, '0')).join('');
}
function hexToHsv(hex) {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  let h = 0;
  if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: (h * 60 + 360) % 360, s: max ? d / max : 0, v: max };
}
function fitCanvas(cv) {
  const dpr = devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
  cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
  const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { g, w, h };
}
function ring(g, x, y) {
  g.lineWidth = 2; g.strokeStyle = '#fff'; g.beginPath(); g.arc(x, y, 7, 0, Math.PI * 2); g.stroke();
  g.lineWidth = 1; g.strokeStyle = 'rgba(0,0,0,.45)'; g.beginPath(); g.arc(x, y, 8.5, 0, Math.PI * 2); g.stroke();
}
function paintPicker() {
  let { g, w, h } = fitCanvas(svCv);
  g.fillStyle = hsvToHex({ h: hsv.h, s: 1, v: 1 }); g.fillRect(0, 0, w, h);
  let gr = g.createLinearGradient(0, 0, w, 0); gr.addColorStop(0, '#fff'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, w, h);
  gr = g.createLinearGradient(0, 0, 0, h); gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(1, '#000');
  g.fillStyle = gr; g.fillRect(0, 0, w, h);
  ring(g, hsv.s * w, (1 - hsv.v) * h);
  ({ g, w, h } = fitCanvas(hueCv));
  gr = g.createLinearGradient(0, 0, 0, h);
  for (let i = 0; i <= 6; i++) gr.addColorStop(i / 6, hsvToHex({ h: (i * 60) % 360, s: 1, v: 1 }));
  g.fillStyle = gr; g.fillRect(0, 0, w, h);
  const y = Math.min(h - 2, Math.max(2, hsv.h / 360 * h));
  g.fillStyle = '#fff'; g.fillRect(0, y - 2, w, 4);
  g.strokeStyle = 'rgba(0,0,0,.45)'; g.lineWidth = 1; g.strokeRect(0.5, y - 2.5, w - 1, 5);
  $('pkSw').style.background = color;
  if (document.activeElement !== $('pkHex')) $('pkHex').value = color.toUpperCase();
  paintPal();
}
function paintPal() {
  const items = recent.map((c, i) => {
    const b = document.createElement('button');
    b.className = 'pal' + (palEditing && i === palSel ? ' sel' : '');
    b.style.background = c; b.dataset.c = c; b.dataset.i = i; b.title = c.toUpperCase();
    if (palEditing) {
      const x = document.createElement('span');
      x.className = 'x'; x.textContent = '×'; x.title = '지우기';
      b.append(x);
    }
    return b;
  });
  if (palEditing && recent.length < PAL_MAX) {
    const add = document.createElement('button');
    add.className = 'add'; add.textContent = '+'; add.title = '지금 색 추가';
    items.push(add);
  }
  $('recent').replaceChildren(...items);
  $('palEdit').textContent = palEditing ? '완료' : '편집';
  $('palEdit').setAttribute('aria-pressed', palEditing);
  $('picker').classList.toggle('pal-editing', palEditing);
}
const savePal = () => localStorage.setItem('recent', JSON.stringify(recent));
function remember(c) {
  if (palEditing || COLORS.includes(c)) return;   // 편집 중엔 줄을 함부로 바꾸지 않아요
  recent = [c, ...recent.filter(x => x !== c)].slice(0, PAL_MAX);
  savePal();
}
// 편집 중에 고른 칸이 있으면, 색을 바꿀 때 그 칸 색도 같이 바뀌어요
function editSelected() {
  if (!palEditing || palSel < 0 || palSel >= recent.length) return;
  recent[palSel] = color; savePal();
}
function setPalEditing(on) { palEditing = on; palSel = -1; palDrag = -1; paintPal(); }
function pickerDrag(cv, apply) {
  let on = false;
  const go = e => {
    const r = cv.getBoundingClientRect();
    apply(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)));
    setColor(hsvToHex(hsv)); editSelected(); paintPicker();
  };
  cv.addEventListener('pointerdown', e => { on = true; cv.setPointerCapture(e.pointerId); go(e); });
  cv.addEventListener('pointermove', e => { if (on) go(e); });
  const end = () => { if (on) { on = false; remember(color); paintPicker(); } };
  cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
}
pickerDrag(svCv, (x, y) => { hsv.s = x; hsv.v = 1 - y; });
pickerDrag(hueCv, (_x, y) => { hsv.h = Math.min(359.9, y * 360); });
$('pkHex').addEventListener('input', e => {
  let v = e.target.value.trim(); if (!v.startsWith('#')) v = '#' + v;
  if (HEX_RE.test(v)) { setColor(v); editSelected(); hsv = hexToHsv(color); paintPicker(); }
});
$('pkHex').addEventListener('change', () => { remember(color); paintPicker(); });
$('recent').onclick = e => {
  if (palEditing) return;   // 편집 중 동작은 아래 pointerdown에서 처리해요
  const b = e.target.closest('.pal'); if (!b) return;
  setColor(b.dataset.c); hsv = hexToHsv(color); remember(color); paintPicker();
};
$('recent').addEventListener('pointerdown', e => {
  if (!palEditing || e.button > 0) return;
  if (e.target.closest('.add')) {
    recent = [...recent.filter(x => x !== color), color].slice(0, PAL_MAX);
    palSel = recent.indexOf(color); savePal(); paintPal(); return;
  }
  const b = e.target.closest('.pal'); if (!b) return;
  const i = +b.dataset.i;
  if (e.target.closest('.x')) {
    recent.splice(i, 1);
    if (palSel === i) palSel = -1; else if (palSel > i) palSel--;
    savePal(); paintPal(); return;
  }
  palSel = palDrag = i;
  setColor(recent[i]); hsv = hexToHsv(color); paintPicker();
  $('recent').setPointerCapture(e.pointerId);
});
$('recent').addEventListener('pointermove', e => {
  if (palDrag < 0) return;
  const over = document.elementFromPoint(e.clientX, e.clientY)?.closest('#recent .pal');
  if (!over) return;
  const j = +over.dataset.i;
  if (j === palDrag) return;
  const [c] = recent.splice(palDrag, 1);
  recent.splice(j, 0, c);
  palSel = palDrag = j;
  savePal(); paintPal();
});
const endPalDrag = () => { palDrag = -1; };
$('recent').addEventListener('pointerup', endPalDrag);
$('recent').addEventListener('pointercancel', endPalDrag);
$('palEdit').onclick = () => setPalEditing(!palEditing);
const pickerOpen = () => document.body.classList.contains('picking');
function openPicker() {
  hsv = hexToHsv(color);
  document.body.classList.add('picking');
  $('more').setAttribute('aria-expanded', true);
  paintPicker();
}
function closePicker() {
  if (palEditing) setPalEditing(false);
  document.body.classList.remove('picking');
  $('more').setAttribute('aria-expanded', false);
}
$('more').onclick = () => pickerOpen() ? closePicker() : openPicker();

const full = () => ({ x: 0, y: 0, w: W, h: H });
let rafPending = false;
function redraw() {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => {
    rafPending = false;
    dg.clearRect(0, 0, W, H);
    strokes.forEach(s => drawStroke(dg, s, full()));
    if (live) drawStroke(dg, live, full());
    $('sendBtn').disabled = sending || !(strokes.length || photo);
    $('undo').disabled = $('wipe').disabled = !(strokes.length || photo);
  });
}

const setMsg = t => { $('msg').textContent = t; };
const pt = e => [Math.min(1, Math.max(0, e.clientX / W)), Math.min(1, Math.max(0, e.clientY / H))];

drawCv.addEventListener('pointerdown', e => {
  if (!isDrawing || photo || e.button > 0) return;
  if (pickerOpen()) closePicker();
  drawCv.setPointerCapture(e.pointerId);
  live = { p: pt(e), c: color, w: SIZES[sizeIx] };
  setMsg('');
  redraw();
});
drawCv.addEventListener('pointermove', e => {
  if (!live) return;
  for (const ev of (e.getCoalescedEvents?.() || [e])) {
    const [x, y] = pt(ev), n = live.p.length;
    if (Math.abs(x - live.p[n - 2]) * W + Math.abs(y - live.p[n - 1]) * H < 2) continue;   // 2px 이내 점은 생략
    live.p.push(x, y);
  }
  redraw();
});
const endStroke = () => { if (live) { strokes.push(live); live = null; redraw(); } };
drawCv.addEventListener('pointerup', endStroke);
drawCv.addEventListener('pointercancel', endStroke);

$('undo').onclick = () => { if (photo) clearPhoto(); else strokes.pop(); redraw(); };
$('wipe').onclick = () => { clearPhoto(); strokes = []; redraw(); };

/* ---------- 사진 보내기: 버튼, 붙여넣기, 끌어다 놓기 ---------- */
function compressPhoto(img) {
  const cv = document.createElement('canvas'), g = cv.getContext('2d');
  const nw = img.naturalWidth, nh = img.naturalHeight;
  for (const max of [1600, 1280, 960, 720]) {
    const k = Math.min(1, max / Math.max(nw, nh));
    cv.width = Math.max(1, Math.round(nw * k)); cv.height = Math.max(1, Math.round(nh * k));
    g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height);   // 투명한 부분은 흰색으로
    g.drawImage(img, 0, 0, cv.width, cv.height);
    for (const q of [0.85, 0.72, 0.6]) {
      const d = cv.toDataURL('image/jpeg', q);
      if (d.length <= PHOTO_MAX) return { d, aspect: Math.min(4, Math.max(0.25, cv.width / cv.height)) };
    }
  }
  return null;
}

async function loadPhoto(src) {
  setMsg('');
  const img = new Image();
  img.src = src;
  try { await img.decode(); } catch { setMsg('이 사진은 열 수 없어요. 사진 버튼으로 골라 보세요'); return; }
  if (!isDrawing) return;
  const enc = compressPhoto(img);
  if (!enc) { setMsg('사진이 너무 커요'); return; }
  photo = enc; strokes = []; live = null;
  $('photoPreview').src = enc.d;
  $('photoEdit').style.opacity = 1;
  document.body.classList.add('has-photo');
  redraw();
}

function clearPhoto() {
  photo = null;
  $('photoPreview').removeAttribute('src');
  document.body.classList.remove('has-photo');
}

$('photo').onclick = async () => {
  const r = await api.pickPhoto();
  if (r?.ok) loadPhoto(r.src); else if (r?.error) setMsg(r.error);
};

let dragDepth = 0;
document.addEventListener('dragenter', e => { e.preventDefault(); if (isDrawing && ++dragDepth === 1) document.body.classList.add('dragging'); });
document.addEventListener('dragleave', () => { if (dragDepth && --dragDepth === 0) document.body.classList.remove('dragging'); });
document.addEventListener('dragover', e => e.preventDefault());
document.addEventListener('drop', e => {
  e.preventDefault();
  dragDepth = 0; document.body.classList.remove('dragging');
  const f = e.dataTransfer?.files?.[0];
  if (!isDrawing || !f) return;
  if (!f.type.startsWith('image/')) { setMsg('사진 파일만 보낼 수 있어요'); return; }
  const fr = new FileReader();
  fr.onload = () => loadPhoto(fr.result);
  fr.readAsDataURL(f);
});
$('cancel').onclick = () => api.endDraw();
$('sendBtn').onclick = send;

document.addEventListener('keydown', e => {
  if (!isDrawing) return;
  const mod = e.ctrlKey || e.metaKey;
  if (e.key === 'Escape') { e.preventDefault(); if (pickerOpen()) closePicker(); else api.endDraw(); }
  else if (e.target === $('pkHex')) return;   // 색 코드 입력 중엔 다른 단축키를 막아요
  else if (mod && e.key === 'Enter') { e.preventDefault(); send(); }
  else if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); $('undo').click(); }
  else if (mod && e.key.toLowerCase() === 'v') {
    e.preventDefault();
    api.pastePhoto().then(r => { if (r?.ok) loadPhoto(r.src); else setMsg('복사된 사진이 없어요'); });
  }
});

/* ---------- 받는 사람 (귓속말) ---------- */
let sendRoom = '';   // 보낼 방 (마지막에 고른 방을 기억해요)
function paintTo() {
  const rs = $('roomSel');
  if (!roomsInfo.some(r => r.code === sendRoom)) sendRoom = roomsInfo[0]?.code || '';
  rs.replaceChildren(...roomsInfo.map(r => new Option(r.label === r.code ? `방 ${r.code}` : r.label, r.code)));
  rs.value = sendRoom;
  $('roomWrap').hidden = roomsInfo.length < 2;
  const info = roomsInfo.find(r => r.code === sendRoom);
  const sel = $('to'), keep = sel.value;
  const others = (info?.list || []).filter(p => p.id !== info.me);
  sel.replaceChildren(new Option('모두에게', ''), ...others.map(p => new Option(`🤫 ${p.name}${p.dnd ? ' 🌙' : ''}`, p.id)));
  sel.value = others.some(p => p.id === keep) ? keep : '';
  sel.classList.toggle('whisper', !!sel.value);
  $('toWrap').hidden = !others.length;
}
$('to').onchange = () => $('to').classList.toggle('whisper', !!$('to').value);
$('roomSel').onchange = () => { sendRoom = $('roomSel').value; $('to').value = ''; paintTo(); };

async function send() {
  if (sending || !(strokes.length || photo)) return;
  endStroke();
  const sent = { ...(photo ? photo : { d: encode(strokes), aspect: W / H }), to: $('to').value || undefined, room: sendRoom };
  sending = true; $('sendBtn').disabled = true; setMsg('');
  const res = await api.send(sent);
  sending = false;
  if (!res?.ok) { setMsg(res?.error || '보내지 못했어요'); redraw(); return; }
  // 보낸 낙서는 내 화면에서 살짝 사라지는 걸로 마무리
  const token = ++fadeToken;
  api.endDraw();
  drawCv.style.transition = $('photoEdit').style.transition = 'opacity .5s';
  drawCv.style.opacity = $('photoEdit').style.opacity = 0;
  await sleep(500);
  if (token !== fadeToken) return;
  strokes = []; clearPhoto(); redraw();
  drawCv.style.transition = $('photoEdit').style.transition = ''; drawCv.style.opacity = 1;
}

api.onDrawMode(on => {
  isDrawing = on;
  document.body.classList.toggle('drawing', on);
  if (on) {
    fadeToken++;
    W = innerWidth; H = innerHeight;
    sizeCanvas(drawCv);
    strokes = []; live = null; setMsg(''); clearPhoto(); closePicker();
    $('to').value = ''; paintTo();   // 귓속말은 매번 새로 골라요 (실수로 한 명에게만 가지 않게)
    drawCv.style.transition = $('photoEdit').style.transition = ''; drawCv.style.opacity = 1;
    redraw();
  } else {
    live = null; setMsg('');
    if (drawCv.style.opacity !== '0') { strokes = []; clearPhoto(); redraw(); }   // 취소면 바로 지워요
  }
});

sizeCanvas(playCv); sizeCanvas(drawCv);
}
