{
const api = window.mist;
const $ = id => document.getElementById(id);
const ROOM_RE = /^[A-Z0-9]{6,12}$/;
let rooms = [], max = 5;

const clean = v => v.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
const setErr = t => { $('err').textContent = t || ''; };

function paint() {
  $('rooms').replaceChildren(...rooms.map((r, i) => {
    const li = document.createElement('li');
    const name = document.createElement('input');
    name.value = r.label; name.maxLength = 12; name.placeholder = '방 이름'; name.setAttribute('aria-label', `${r.code} 방 이름`);
    name.oninput = () => { r.label = name.value; };
    const code = document.createElement('code'); code.textContent = r.code;
    const del = document.createElement('button');
    del.type = 'button'; del.className = 'x'; del.textContent = '×'; del.title = '이 방에서 나가기';
    del.setAttribute('aria-label', `${r.label || r.code} 방에서 나가기`);
    del.onclick = () => { rooms.splice(i, 1); paint(); setErr(''); };
    li.append(name, code, del);
    return li;
  }));
  $('count').textContent = `${rooms.length}/${max}`;
  $('addBox').hidden = rooms.length >= max;
  if (!rooms.length) {
    const li = document.createElement('li'); li.className = 'empty'; li.textContent = '아직 방이 없어요. 아래에서 추가하세요';
    $('rooms').append(li);
  }
}

function addRoom() {
  const code = clean($('room').value);
  if (!ROOM_RE.test(code)) { setErr('방 코드는 영문·숫자 6~12자예요'); $('room').focus(); return false; }
  if (rooms.some(r => r.code === code)) { setErr('이미 들어가 있는 방이에요'); return false; }
  if (rooms.length >= max) { setErr(`방은 ${max}개까지 넣을 수 있어요`); return false; }
  rooms.push({ code, label: $('label').value.trim().slice(0, 12) });
  $('room').value = ''; $('label').value = ''; setErr('');
  paint();
  return true;
}

$('gen').onclick = () => {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   // 헷갈리는 I, O, 0, 1은 뺐어요
  const r = crypto.getRandomValues(new Uint8Array(8));
  $('room').value = Array.from(r, n => abc[n % abc.length]).join('');
  setErr('');
  $('label').focus();
};
$('add').onclick = addRoom;
for (const id of ['room', 'label']) $(id).addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addRoom(); } });

$('form').onsubmit = async e => {
  e.preventDefault();
  // 코드를 적어 놓고 '방 추가'를 안 눌렀으면 같이 넣어 줘요
  if ($('room').value.trim() && !addRoom()) return;
  $('save').disabled = true;
  const res = await api.setProfile({ name: $('name').value, rooms });
  $('save').disabled = false;
  if (!res?.ok) { setErr(res?.error || '저장하지 못했어요'); return; }
  api.closeSettings();
};

(async () => {
  const p = await api.getProfile();
  if (!p) return;
  $('name').value = p.name;
  rooms = p.rooms.map(r => ({ ...r }));
  max = p.max || 5;
  $('key').textContent = p.shortcut;
  paint();
  (p.name ? (rooms.length ? $('save') : $('room')) : $('name')).focus();
})();
}
