const canvas = document.querySelector('canvas');
const ctx = canvas.getContext('2d');
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const smooth = t => t * t * (3 - 2 * t);

// Bradley Hand centerlines. Each cubic ends at a change in hand speed.
// [duration, control points, endpoint, speed at this join]
const gestures = [
  [100, 46, 92, [
    [145, 55, 107, 44, 165, 49, 187, 0.12],
    [166, 52, 202, 102, 95, 120, 95, 0.18],
    [136, 137, 94, 124, 193, 142, 189, 0.16],
    [143, 155, 185, 192, 100, 205, 101, 0.15],
    [124, 207, 111, 187, 192, 219, 190, 0.75],
    [63, 231, 190, 244, 173, 258, 161, 1.1]
  ]],
  [945, 296, 91, [
    [151, 301, 103, 276, 192, 297, 193, 0.54],
    [83, 307, 195, 336, 165, 349, 164, 1]
  ]],
  [1280, 446, 100, [
    [79, 441, 81, 393, 100, 382, 118, 0.74],
    [99, 369, 139, 399, 145, 421, 150, 1.28],
    [106, 445, 155, 470, 168, 449, 182, 0.84],
    [92, 435, 191, 377, 205, 359, 179, 1.05]
  ]],
  [1780, 509, 53, [
    [178, 514, 78, 490, 184, 525, 191, 0.64],
    [78, 544, 196, 557, 181, 568, 173, 1.1]
  ]],
  [2140, 476, 104, [
    [120, 491, 111, 556, 103, 577, 102, 1.15]
  ]],
  // Return to dot the i after crossing the t.
  [2480, 288, 50, [
    [92, 296, 39, 307, 20, 319, 11, 0.82]
  ]]
];

// Sample by arc length so the curve geometry doesn't dictate spray speed.
const marks = [];
for (const [stroke, [start, x, y, segments]] of gestures.entries()) {
  let time = start, px = x, py = y, speed = 0.24;
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  for (const [duration, ax, ay, bx, by, ex, ey, exit] of segments) {
    path.setAttribute('d', `M${px} ${py} C${ax} ${ay} ${bx} ${by} ${ex} ${ey}`);
    const length = path.getTotalLength();
    const count = Math.ceil(length * 2);
    for (let n = 0; n <= count; n++) {
      const t = n / count;
      const distance = smooth(t) + t * (1 - t) * ((1 - t) * speed - t * exit);
      const p = path.getPointAtLength(distance * length);
      marks.push({ stroke, x: p.x, y: p.y, time: time + duration * t });
    }
    px = ex; py = ey; speed = exit;
    time += duration;
  }
}

// Keep the spray footprint separate from the logo and airborne mist.
const logo = new Image();
const mask = document.createElement('canvas');
mask.width = 600;
mask.height = 275;
const coverage = mask.getContext('2d');
const fog = document.createElement('canvas');
fog.width = fog.height = 160;
const air = fog.getContext('2d');
const gradient = air.createRadialGradient(80, 80, 0, 80, 80, 80);
gradient.addColorStop(0, '#46baff');
gradient.addColorStop(0.32, '#63caff99');
gradient.addColorStop(0.68, '#83d8ff36');
gradient.addColorStop(1, '#83d8ff00');
air.fillStyle = gradient;
air.fillRect(0, 0, 160, 160);

ctx.setTransform(0.78, 0, 0, 0.78, 286, 216);
let next = 0;
function paint(ms) {
  if (next && marks[next - 1].time > ms) {
    coverage.clearRect(0, 0, 600, 275);
    next = 0;
  }
  while (next < marks.length && marks[next].time <= ms) {
    const { stroke } = marks[next];
    coverage.save();
    coverage.beginPath();
    if (stroke === 3) {
      // Keep the t stem narrow through the junction until the crossbar pass.
      coverage.moveTo(496, 0);
      coverage.lineTo(520, 0);
      coverage.lineTo(518, 123);
      coverage.lineTo(600, 127);
      coverage.lineTo(600, 275);
      coverage.lineTo(474, 275);
      coverage.lineTo(474, 125);
      coverage.lineTo(495, 120);
    } else if (stroke === 4) {
      coverage.rect(472, 84, 128, 42);
    } else {
      coverage.rect(0, 0, 472, 275);
    }
    coverage.clip();
    coverage.beginPath();
    while (marks[next]?.stroke === stroke && marks[next].time <= ms) {
      const { x, y } = marks[next++];
      const radius = stroke === 4 ? 13 : 18;
      coverage.moveTo(x + radius, y);
      coverage.arc(x, y, radius, 0, 2 * Math.PI);
    }
    coverage.fill();
    coverage.restore();
  }
  ctx.clearRect(-200, -200, 1000, 800);
  ctx.drawImage(logo, 0, 0, 600, 275);
  if (next < marks.length) {
    ctx.globalCompositeOperation = 'destination-in';
    ctx.drawImage(mask, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
  }

  // Short-lived overlapping plumes expand and drift upward after release.
  let cursor = next - 1;
  for (let delay = 0; delay < 160 && cursor >= 0; delay += 16) {
    while (cursor >= 0 && marks[cursor].time > ms - delay) cursor--;
    if (cursor < 0) break;
    const { x, y, time } = marks[cursor];
    if (ms - delay - time > 12) continue;
    const t = delay / 160;
    const r = 44 + 45 * t;
    const drift = Math.sin(time / 53) * 15 * t;
    ctx.globalAlpha = 0.34 * (1 - t) ** 2;
    ctx.drawImage(fog, x + drift - r, y - 26 * t - r, 2 * r, 2 * r);
  }
  ctx.globalAlpha = 1;
}

let start;
function frame(now) {
  start ??= now;
  const elapsed = now - start;
  paint(reduced ? 2800 : elapsed);
  if (elapsed < (reduced ? 850 : 3110)) requestAnimationFrame(frame);
  else outro();
}

// 다 그린 뒤: 흰 카드와 'ist'는 사라지고, m만 남아서 메뉴 막대 아이콘 자리로 날아가요
// (Mac이 아니거나 아이콘 자리를 모르면 그냥 사라져요)
async function outro() {
  const card = document.getElementById('card');
  const fadeCard = ms => card.animate([{ opacity: 1 }, { opacity: 0 }], { duration: ms, easing: 'ease-out', fill: 'forwards' }).finished;
  const wantsFly = new URLSearchParams(location.search).has('fly') && !reduced;
  // 앱(main.js)에게 메뉴 막대 아이콘 자리를 물어봐요. 1.5초 안에 답이 없으면 그냥 사라져요
  const target = wantsFly && await new Promise(resolve => {
    window.flyTo = (x, y, size) => resolve(Number.isFinite(x) && Number.isFinite(y) ? { tx: x, ty: y, size: Number(size) || 21 } : null);
    setTimeout(() => resolve(null), 1500);
    document.title = 'mist-where';
  });
  if (!target) {
    await fadeCard(240);
    document.title = 'mist-ready';
    return;
  }
  const { tx, ty, size } = target;

  // 로고 그림(mist.png 1200×550) 안에서 m이 있는 자리
  const M = { x: 73, y: 170, w: 450, h: 234 };
  const LOGO = 0.78 * 0.5;                       // 캔버스에 그릴 때 쓴 배율 (ctx 0.78 × 600/1200)
  const r = canvas.getBoundingClientRect(), k = r.width / canvas.width;
  const left = r.left + (286 + LOGO * M.x) * k, top = r.top + (216 + LOGO * M.y) * k;
  const w = LOGO * M.w * k, h = LOGO * M.h * k;

  const m = document.createElement('canvas');
  const dpr = devicePixelRatio || 1;
  m.width = Math.round(w * dpr); m.height = Math.round(h * dpr);
  m.className = 'fly';
  m.style.width = w + 'px'; m.style.height = h + 'px';
  m.style.left = left + 'px'; m.style.top = top + 'px';
  m.getContext('2d').drawImage(logo, M.x, M.y, M.w, M.h, 0, 0, m.width, m.height);
  document.body.append(m);

  const s = size / w;                            // 도착할 아이콘의 m 너비 (Mac 메뉴 막대 21, 윈도우 작업 표시줄 16)
  const dx = tx - (left + w / 2), dy = ty - (top + h / 2);
  fadeCard(320);
  await m.animate([
    { transform: 'translate(0, 0) scale(1)' },
    { transform: `translate(0, 14px) scale(1.06)`, offset: 0.18 },          // 살짝 웅크렸다가
    { transform: `translate(${dx}px, ${dy}px) scale(${s})` }               // 휙 날아가요
  ], { duration: 900, delay: 220, easing: 'cubic-bezier(.6, 0, .25, 1)', fill: 'forwards' }).finished;

  document.title = 'mist-landed';               // 이 순간 진짜 메뉴 막대 아이콘이 나타나요
  await m.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 220, fill: 'forwards' }).finished;
  document.title = 'mist-ready';
}
logo.onload = () => requestAnimationFrame(frame);
logo.src = 'mist.png';
