{
const api = window.mist;
const $ = id => document.getElementById(id);
const PREC = 10000;
const PHOTO_RE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
let data = null, tab = '';   // '' = 전체

function decode(d) {
  let raw;
  try { raw = JSON.parse(d); } catch { return null; }
  if (!Array.isArray(raw) || !raw.length || raw.length > 2000) return null;
  const out = [];
  for (const s of raw) {
    if (!Array.isArray(s) || s.length !== 3) return null;
    const [c, w, p] = s;
    if (typeof c !== 'string' || !/^#[0-9a-f]{6}$/i.test(c) || typeof w !== 'number' || !(w > 0 && w <= 50)) return null;
    if (!Array.isArray(p) || !p.length || p.length % 2 || !p.every(v => typeof v === 'number' && v >= 0 && v <= PREC)) return null;
    out.push({ c, w, p: p.map(v => v / PREC) });
  }
  return out;
}

// 낙서를 작은 그림으로: 그린 부분만 잘라서 칸에 꽉 차게
function thumb(strokes, aspect) {
  const TW = 320, TH = 240;
  const cv = document.createElement('canvas');
  cv.width = TW; cv.height = TH; cv.className = 'thumb';
  const g = cv.getContext('2d');
  const VW = aspect * 1000, VH = 1000;   // 보낸 화면 크기 (가로:세로 비율만 맞춘 가상 크기)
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
  const ox = (TW - (x1 - x0) * k) / 2 - x0 * k, oy = (TH - (y1 - y0) * k) / 2 - y0 * k;
  g.lineCap = g.lineJoin = 'round';
  for (const s of strokes) {
    const X = i => ox + s.p[i] * VW * k, Y = i => oy + s.p[i + 1] * VH * k, n = s.p.length;
    g.strokeStyle = g.fillStyle = s.c;
    g.lineWidth = Math.max(1.2, s.w / 1000 * VW * k);
    g.shadowColor = 'rgba(0,0,0,.25)'; g.shadowBlur = 2;
    if (n === 2) { g.beginPath(); g.arc(X(0), Y(0), g.lineWidth / 2, 0, Math.PI * 2); g.fill(); continue; }
    g.beginPath(); g.moveTo(X(0), Y(0));
    for (let i = 2; i < n - 2; i += 2) g.quadraticCurveTo(X(i), Y(i), (X(i) + X(i + 2)) / 2, (Y(i) + Y(i + 2)) / 2);
    g.lineTo(X(n - 2), Y(n - 2));
    g.stroke();
  }
  return cv;
}

function ago(at) {
  const m = Math.floor((Date.now() - at) / 60000);
  if (m < 1) return '방금';
  if (m < 60) return `${m}분 전`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}시간 전` : `${Math.floor(h / 24)}일 전`;
}

const message = t => { const p = document.createElement('p'); p.className = 'msg'; p.textContent = t; return p; };

function paint() {
  if (!data) return;
  const tabs = $('tabs');
  tabs.hidden = !data.many;
  tabs.replaceChildren(...[{ code: '', label: '전체' }, ...data.rooms].map(r => {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = r.code && r.label === r.code ? `방 ${r.code}` : r.label;
    b.setAttribute('aria-pressed', tab === r.code);
    b.onclick = () => { tab = r.code; paint(); };
    return b;
  }));
  const items = data.rooms.filter(r => !tab || r.code === tab)
    .flatMap(r => r.items.map(it => ({ ...it, room: r.code, label: r.label })))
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
    b.title = '화면에 다시 보여주기';
    const meta = document.createElement('span'); meta.className = 'meta';
    const who = document.createElement('b'); who.textContent = String(it.name || '누군가').slice(0, 20);
    const when = document.createElement('small'); when.textContent = (data.many ? `${it.label === it.room ? `방 ${it.room}` : it.label} · ` : '') + ago(it.at);
    meta.append(who, when);
    b.append(pic, meta);
    b.onclick = () => api.replay({ id: it.id, name: it.name, d: it.d, aspect: it.aspect, room: it.room });
    cards.push(b);
  }
  const offline = data.rooms.filter(r => !r.online).length;
  $('grid').replaceChildren(...(cards.length ? cards : [message(offline === data.rooms.length ? '서버에 연결되어 있지 않아요. 잠시 후 새로 고침 해 주세요' : '아직 지난 낙서가 없어요')]));
}

async function load() {
  $('reload').disabled = true;
  $('grid').replaceChildren(message('불러오는 중…'));
  data = await api.getHistory();
  $('reload').disabled = false;
  if (!data) return;
  if (tab && !data.rooms.some(r => r.code === tab)) tab = '';
  paint();
}

$('reload').onclick = load;
api.onHistoryRefresh(load);
load();
}
