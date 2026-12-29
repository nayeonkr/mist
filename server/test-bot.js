// 혼자 시험할 때 쓰는 '따라쟁이' 봇이에요.
// 방에 들어가서 누가 낙서를 보내면 2초 뒤에 똑같이 돌려보내요.
//
//   node test-bot.js <방코드> [서버주소]
//   예) node test-bot.js QWER1234
//       node test-bot.js QWER1234 wss://mist-relay-gtsy3.fly.dev
const WebSocket = require('ws');

const room = (process.argv[2] || '').toUpperCase();
const url = process.argv[3] || 'ws://localhost:8080';
const NAME = '따라쟁이';
if (!/^[A-Z0-9]{6,12}$/.test(room)) {
  console.log('사용법: node test-bot.js <방코드> [서버주소]');
  process.exit(1);
}

const log = (...a) => console.log(new Date().toLocaleTimeString('ko-KR'), ...a);

// 처음 들어올 때 인사로 보내는 하트
function heart() {
  const p = [];
  for (let i = 0; i <= 60; i++) {
    const t = (i / 60) * Math.PI * 2;
    const x = 16 * Math.sin(t) ** 3;
    const y = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t);
    p.push(Math.round((0.5 + x / 50) * 10000), Math.round((0.45 - y / 50) * 10000));
  }
  return JSON.stringify([['#ff3b30', 14, p]]);
}

let ref = 0, retry = 1000;
function connect() {
  const ws = new WebSocket(url);
  const send = (d, aspect) => ws.send(JSON.stringify({ type: 'doodle', ref: ++ref, d, aspect }));

  ws.on('open', () => {
    retry = 1000;
    log(`${url} 연결됨 · 방 ${room}`);
    ws.send(JSON.stringify({ type: 'join', room, name: NAME }));
    setTimeout(() => { send(heart(), 16 / 10); log('인사 낙서(하트)를 보냈어요'); }, 1500);
  });

  ws.on('message', raw => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (m.type === 'room') log(`방 인원 ${m.count}명`);
    else if (m.type === 'ack' && !m.ok) log('보내기 실패:', m.error);
    else if (m.type === 'doodle') {
      log(`${m.name}님 낙서 받음 (${m.d.length}자) → 2초 뒤에 똑같이 돌려보낼게요`);
      setTimeout(() => {
        try { send(m.d, m.aspect); log('돌려보냈어요'); } catch (e) { log('돌려보내지 못했어요:', e.message); }
      }, 2000);
    }
  });

  ws.on('close', () => {
    log(`연결이 끊겼어요. ${retry / 1000}초 뒤 다시 연결해요`);
    setTimeout(connect, retry);
    retry = Math.min(retry * 2, 30000);
  });
  ws.on('error', e => log('오류:', e.message));
}
connect();
