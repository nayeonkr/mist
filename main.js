const { app, BrowserWindow, ipcMain, screen, globalShortcut, Tray, Menu, nativeImage, powerMonitor, dialog, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const WebSocket = require('ws');

const serverConfig = require('./server-config');

const SHORTCUT = 'CommandOrControl+Shift+D';
const SHORTCUT_LABEL = process.platform === 'darwin' ? '⌘⇧D' : 'Ctrl+Shift+D';
const ROOM_RE = /^[A-Z0-9]{6,12}$/;
const MAX_DATA = 1000000;     // 낙서·사진 데이터 최대 길이 (server/server.js와 같아야 해요)
const MAX_PHOTO_FILE = 40 * 1024 * 1024;   // 고를 수 있는 사진 파일 크기
const PHOTO_MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp' };
const SEND_TIMEOUT = 10000;
const DEAD_AFTER = 70000;     // 서버 신호가 이만큼 없으면 끊긴 걸로 봐요

// 설정 폴더는 mist. 예전 이름(낙서) 때 쓰던 폴더가 있으면 처음 한 번 mist로 옮겨요 (이름·방 코드·색 목록 유지)
app.setPath('userData', path.join(app.getPath('appData'), 'mist'));
try {
  const oldDir = path.join(app.getPath('appData'), '낙서'), newDir = app.getPath('userData');
  if (fs.existsSync(oldDir) && !fs.existsSync(newDir)) fs.renameSync(oldDir, newDir);
} catch { /* 옮기지 못하면 새로 시작해요 */ }

// 낙서 도착 소리를 클릭 없이도 낼 수 있게
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  start();
}

function start() {
  /* ---------- 설정 저장 ---------- */
  const CONFIG_PATH = path.join(app.getPath('userData'), 'config.json');
  let config = {};
  try { config = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); } catch { /* 처음 실행 */ }
  const saveConfig = () => {
    try { fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2)); } catch (e) { console.error(e); }
  };
  // 방 여러 개: [{ code, label }]. 예전 설정(room 하나)은 처음 한 번 옮겨요
  const MAX_ROOMS = 5;
  if (!Array.isArray(config.rooms)) {
    config.rooms = ROOM_RE.test(config.room || '') ? [{ code: config.room, label: '' }] : [];
    delete config.room;
    saveConfig();
  }
  const hasProfile = () => !!(config.name && config.rooms.length);
  const labelOf = code => { const r = config.rooms.find(x => x.code === code); return (r && r.label) || code; };
  const many = () => config.rooms.length > 1;

  let overlay = null, settingsWin = null, historyWin = null, tray = null;
  let drawing = false;
  let appStatus = '';    // 방과 상관없는 알림 (단축키 오류 등). 없으면 빈칸
  let queued = 0;                    // 방해 금지 중에 모아 둔 낙서 수
  const prefs = () => ({ dnd: !!config.dnd, sound: config.sound !== false });

  const toOverlay = (ch, data) => { if (overlay && !overlay.isDestroyed()) overlay.webContents.send(ch, data); };
  const setStatus = text => { appStatus = text; updateTray(); };

  /* ---------- 중계 서버 연결: 방마다 연결 하나씩 ---------- */
  const SERVER_URL = process.env.MIST_SERVER || serverConfig.url;
  const conns = new Map();   // 방 코드 → 연결 상태
  let refSeq = 0;

  function sendMembers() {
    toOverlay('members', { rooms: config.rooms.map(r => {
      const c = conns.get(r.code);
      return { code: r.code, label: labelOf(r.code), me: c?.myId || null, list: c?.members || [] };
    }) });
  }

  // 설정에 있는 방은 연결하고, 빠진 방은 끊어요
  function syncRooms(restart = false) {
    for (const [code, c] of conns) if (restart || !config.rooms.some(r => r.code === code)) closeRoom(c);
    if (!/^wss?:\/\//.test(SERVER_URL || '')) { setStatus('server-config.js에 서버 주소를 넣어주세요'); return; }
    if (config.name) for (const r of config.rooms) if (!conns.has(r.code)) {
      const c = { code: r.code, ws: null, gen: 0, retryTimer: null, deadTimer: null, retryMs: 1000, myId: null, members: [], status: '연결 중…', pending: new Map(), historyWait: [] };
      conns.set(r.code, c);
      connect(c);
    }
    sendMembers();
    updateTray();
  }

  function closeRoom(c) {
    c.gen++; c.closed = true;
    clearTimeout(c.retryTimer); clearTimeout(c.deadTimer);
    if (c.ws) { c.ws.removeAllListeners(); c.ws.on('error', () => {}); c.ws.terminate(); c.ws = null; }
    failPending(c, '방 설정이 바뀌었어요. 다시 보내주세요');
    conns.delete(c.code);
  }

  const failPending = (c, error) => { for (const done of c.pending.values()) done({ ok: false, error }); c.pending.clear(); };
  const setRoomStatus = (c, text) => { c.status = text; updateTray(); };

  function connect(c) {
    if (c.closed) return;
    const my = ++c.gen;
    clearTimeout(c.retryTimer); clearTimeout(c.deadTimer);
    if (c.ws) { c.ws.removeAllListeners(); c.ws.on('error', () => {}); c.ws.terminate(); c.ws = null; }
    failPending(c, '연결이 바뀌었어요. 다시 보내주세요');
    setRoomStatus(c, '연결 중…');
    const sock = new WebSocket(SERVER_URL, { handshakeTimeout: 10000 });
    c.ws = sock;
    const alive = () => {
      clearTimeout(c.deadTimer);
      c.deadTimer = setTimeout(() => { if (my === c.gen) sock.terminate(); }, DEAD_AFTER);
    };

    sock.on('open', () => {
      c.retryMs = 1000;
      alive();
      sock.send(JSON.stringify({ type: 'join', room: c.code, name: config.name, dnd: !!config.dnd }));
    });
    sock.on('ping', alive);
    sock.on('message', raw => {
      if (my !== c.gen) return;
      alive();
      let m;
      try { m = JSON.parse(raw); } catch { return; }
      if (m.type === 'hello') c.myId = typeof m.id === 'string' ? m.id : null;
      else if (m.type === 'room') {
        c.members = Array.isArray(m.members) ? m.members.filter(p => p && typeof p.id === 'string').map(p => ({
          id: p.id, name: String(p.name || '').slice(0, 20), dnd: !!p.dnd
        })) : [];
        sendMembers();
        setRoomStatus(c, `연결됨 · ${m.count}명`);
      }
      else if (m.type === 'doodle') toOverlay('doodle', { id: m.id, name: m.name, d: m.d, aspect: m.aspect, whisper: !!m.whisper, room: c.code, label: many() ? labelOf(c.code) : '' });
      else if (m.type === 'react') { if (!config.dnd) toOverlay('react', { name: String(m.name || '').slice(0, 20), emoji: m.emoji, label: many() ? labelOf(c.code) : '' }); }
      else if (m.type === 'history') { const w = c.historyWait; c.historyWait = []; w.forEach(fn => fn(Array.isArray(m.items) ? m.items : [])); }
      else if (m.type === 'ack') { const done = c.pending.get(m.ref); if (done) { c.pending.delete(m.ref); done({ ok: !!m.ok, error: m.error }); } }
      else if (m.type === 'error') setRoomStatus(c, String(m.error || '서버 오류'));
    });
    sock.on('error', err => console.error('서버 연결 오류:', c.code, err.message));
    sock.on('close', () => {
      if (my !== c.gen) return;
      clearTimeout(c.deadTimer);
      c.ws = null;
      c.members = []; sendMembers();
      failPending(c, '연결이 끊겼어요. 다시 보내주세요');
      setRoomStatus(c, '끊김 · 다시 연결하는 중…');
      c.retryTimer = setTimeout(() => { if (my === c.gen) connect(c); }, c.retryMs);
      c.retryMs = Math.min(c.retryMs * 2, 30000);
    });
  }
  const openConn = code => { const c = conns.get(code); return c?.ws?.readyState === WebSocket.OPEN ? c : null; };
  const sendAll = msg => { for (const c of conns.values()) if (c.ws?.readyState === WebSocket.OPEN) c.ws.send(JSON.stringify(msg)); };

  // 지난 낙서: 방마다 서버에 물어보고 모아서 돌려줘요
  function fetchHistory(c) {
    return new Promise(resolve => {
      if (c?.ws?.readyState !== WebSocket.OPEN) return resolve([]);
      const t = setTimeout(() => resolve([]), 6000);
      c.historyWait.push(items => { clearTimeout(t); resolve(items); });
      if (c.historyWait.length === 1) c.ws.send(JSON.stringify({ type: 'history' }));
    });
  }

  /* ---------- 오버레이 창 ---------- */
  const cursorDisplay = () => screen.getDisplayNearestPoint(screen.getCursorScreenPoint());

  function moveOverlayTo(display) {
    const b = overlay.getBounds(), d = display.bounds;
    if (b.x !== d.x || b.y !== d.y || b.width !== d.width || b.height !== d.height) overlay.setBounds(d);
  }

  function createOverlay() {
    overlay = new BrowserWindow({
      ...cursorDisplay().bounds,
      transparent: true, backgroundColor: '#00000000', frame: false, hasShadow: false,
      resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false,
      skipTaskbar: true, focusable: false, alwaysOnTop: true, enableLargerThanScreen: true, show: false,
      acceptFirstMouse: true,   // 받은 낙서 옆 리액션 버튼을 한 번에 누를 수 있게
      title: 'mist',
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false
      }
    });
    overlay.setAlwaysOnTop(true, 'screen-saver');
    if (process.platform !== 'win32') overlay.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    overlay.setIgnoreMouseEvents(true, { forward: true });   // 클릭은 아래 앱으로, 마우스 위치만 알려 받아요 (리액션 버튼용)
    overlay.loadFile(path.join(__dirname, 'src', 'overlay.html'));
    overlay.once('ready-to-show', () => overlay.showInactive());
    lockDown(overlay);
  }

  // 시작 화면: mist 글씨를 스프레이로 그린 뒤, Mac에선 m만 남아서 메뉴 막대 자리로 날아가 아이콘이 돼요
  let splash;
  // 메뉴 막대 아이콘들의 화면 위치 (native/trayspot 도우미가 읽어 줘요. macOS 26은 앱한테 직접 안 알려 줘요)
  const TRAYSPOT = app.isPackaged ? path.join(process.resourcesPath, 'trayspot') : path.join(__dirname, 'native', 'trayspot');
  const statusItems = () => new Promise(resolve => {
    if (process.platform !== 'darwin') return resolve(null);
    execFile(TRAYSPOT, { timeout: 1500 }, (err, out) => {
      try { resolve(err ? null : JSON.parse(out).filter(i => i.w > 0 && i.h > 0)); } catch { resolve(null); }
    });
  });

  // m이 날아갈 메뉴 막대 아이콘 자리.
  // 새로 켜진 앱의 아이콘은 메뉴 막대 맨 왼쪽에 자리 잡아요. 그래서 mist 아이콘과 같은 너비(38)인 칸 중
  // 1) 지난번에 메뉴를 열었던 마우스 자리에 있는 칸(아이콘을 옮겨 둔 경우), 2) 맨 왼쪽 칸, 3) 그것도 없으면 오른쪽 위 어림값
  const TRAY_RIGHT_GUESS = 300;
  const TRAY_SLOT_W = 38;
  async function trayTarget() {
    if (process.platform === 'win32') return trayTargetWindows();
    if (process.platform !== 'darwin') return null;
    const display = screen.getPrimaryDisplay(), db = display.bounds;
    const barH = (display.workArea.y - db.y) || 24;
    const remembered = Number(config.trayRight) > 0 ? db.x + db.width - Number(config.trayRight) : null;
    const items = (await statusItems() || []).filter(i =>
      i.y >= db.y && i.y <= db.y + 4 && i.x >= db.x && i.x + i.w <= db.x + db.width && Math.abs(i.w - TRAY_SLOT_W) <= 2);
    const slot = (remembered != null && items.find(i => remembered >= i.x && remembered < i.x + i.w))
      || items.sort((a, b) => a.x - b.x)[0];
    if (slot) return { display, tx: slot.x + slot.w / 2 - db.x, ty: slot.y + slot.h / 2 - db.y };
    const right = remembered != null ? Number(config.trayRight) : TRAY_RIGHT_GUESS;
    return { display, tx: Math.round(db.width - right), ty: Math.round(barH / 2) };
  }

  // 윈도우는 아이콘 위치를 알려 줘요. 다만 작업 표시줄의 ^(숨겨진 아이콘) 안에 들어가 있으면
  // 보이는 자리가 없으니 날아가지 않아요
  function trayTargetWindows() {
    const b = tray.getBounds();
    if (!(b.width > 0 && b.height > 0)) return null;
    const display = screen.getPrimaryDisplay(), db = display.bounds, wa = display.workArea;
    const cx = b.x + b.width / 2, cy = b.y + b.height / 2;
    const onScreen = cx >= db.x && cx < db.x + db.width && cy >= db.y && cy < db.y + db.height;
    const inWorkArea = cx >= wa.x && cx < wa.x + wa.width && cy >= wa.y && cy < wa.y + wa.height;
    if (!onScreen || inWorkArea) return null;   // 작업 표시줄 위에 있을 때만 (주 모니터)
    return { display, tx: cx - db.x, ty: cy - db.y, size: 16 };
  }

  function showSplash(onFinish) {
    const fly = process.platform === 'darwin' || process.platform === 'win32';
    if (!fly) showTrayIcon();
    const display = screen.getPrimaryDisplay();
    const win = splash = new BrowserWindow({
      ...display.bounds, transparent: true, backgroundColor: '#00000000', frame: false, hasShadow: false,
      show: false, resizable: false, movable: false, focusable: false, skipTaskbar: true,
      enableLargerThanScreen: true, alwaysOnTop: true,
      webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false }
    });
    win.setAlwaysOnTop(true, 'screen-saver');    // 메뉴 막대보다 위에 그려야 아이콘 자리까지 날아갈 수 있어요
    win.setIgnoreMouseEvents(true);              // 애니메이션 중에도 클릭은 뒤로 그대로 통과
    if (process.platform === 'darwin') win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
    lockDown(win);
    const finish = () => {
      if (splash !== win) return;
      win.destroy();
      onFinish();
    };
    const timeout = setTimeout(finish, 7000);
    win.once('closed', () => { clearTimeout(timeout); splash = null; showTrayIcon(); });
    win.once('ready-to-show', () => { if (!win.isDestroyed()) win.showInactive(); });
    win.on('page-title-updated', (_, title) => {
      if (title === 'mist-where') {
        // 날아가기 직전에 자리를 찾아요. 메뉴 막대 칸은 앱이 켜지고 0.5~1초 뒤에야 생기거든요
        trayTarget().then(t => {
          if (win.isDestroyed()) return;
          if (!t) showTrayIcon();
          if (process.env.MIST_DEBUG) console.log('[splash] fly to', t && t.tx, t && t.ty);
          win.webContents.executeJavaScript(t ? `flyTo(${t.tx}, ${t.ty}, ${t.size || 21})` : 'flyTo(null, null)').catch(() => {});
        });
      } else if (title === 'mist-landed') showTrayIcon();   // m이 도착한 순간 진짜 아이콘으로 바꿔요
      else if (title === 'mist-ready') finish();
    });
    win.loadFile(path.join(__dirname, 'src', 'splash.html'), fly ? { query: { fly: '1' } } : {}).catch(finish);
  }

  function startDraw() {
    splash?.destroy();
    if (!hasProfile()) return openSettings();
    if (drawing) return endDraw();          // 단축키를 한 번 더 누르면 취소
    drawing = true;
    moveOverlayTo(cursorDisplay());
    overlay.setIgnoreMouseEvents(false);
    overlay.setFocusable(true);
    if (process.platform === 'darwin') app.focus({ steal: true });
    overlay.showInactive();
    overlay.focus();
    toOverlay('draw-mode', true);
  }

  function endDraw() {
    if (!drawing) return;
    drawing = false;
    overlay.setIgnoreMouseEvents(true, { forward: true });
    overlay.setFocusable(false);
    overlay.blur();
    toOverlay('draw-mode', false);
  }

  /* ---------- 설정 창 ---------- */
  function openSettings() {
    splash?.destroy();
    if (settingsWin && !settingsWin.isDestroyed()) { settingsWin.show(); settingsWin.focus(); return; }
    settingsWin = new BrowserWindow({
      width: 400, height: 680, useContentSize: true, resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
      title: 'mist 설정', backgroundColor: '#ffffff', show: false,
      icon: path.join(__dirname, 'assets', 'icon.png'),
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
    });
    settingsWin.setMenu(null);
    settingsWin.loadFile(path.join(__dirname, 'src', 'settings.html'));
    settingsWin.once('ready-to-show', () => {
      if (process.platform === 'darwin') app.focus({ steal: true });
      settingsWin.show();
    });
    lockDown(settingsWin);
  }

  /* ---------- 지난 낙서 창 ---------- */
  function openHistory() {
    splash?.destroy();
    if (historyWin && !historyWin.isDestroyed()) { historyWin.show(); historyWin.focus(); historyWin.webContents.send('history-refresh'); return; }
    historyWin = new BrowserWindow({
      width: 560, height: 620, minWidth: 380, minHeight: 360, useContentSize: true, minimizable: false, fullscreenable: false,
      title: '지난 낙서', backgroundColor: '#ffffff', show: false,
      icon: path.join(__dirname, 'assets', 'icon.png'),
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
    });
    historyWin.setMenu(null);
    historyWin.loadFile(path.join(__dirname, 'src', 'history.html'));
    historyWin.once('ready-to-show', () => {
      if (process.platform === 'darwin') app.focus({ steal: true });
      historyWin.show();
    });
    lockDown(historyWin);
  }

  // 앱 화면이 다른 페이지로 이동하거나 새 창을 여는 걸 막아요
  function lockDown(win) {
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', e => e.preventDefault());
  }

  /* ---------- 트레이 ---------- */
  function updateTray() {
    if (!tray) return;
    const roomLines = config.rooms.map(r => {
      const c = conns.get(r.code);
      return [
        { label: `${r.label ? r.label : `방 ${r.code}`} · ${c ? c.status : '연결 안 됨'}`, enabled: false },
        ...(c?.members || []).map(p => ({ label: `     ${p.name}${p.id === c.myId ? ' (나)' : ''}${p.dnd ? ' 🌙' : ''}`, enabled: false }))
      ];
    }).flat();
    const online = [...conns.values()].filter(c => c.ws?.readyState === WebSocket.OPEN).length;
    const summary = !hasProfile() ? '방 설정이 필요해요' : appStatus || `방 ${config.rooms.length}개 중 ${online}개 연결됨`;
    tray.setToolTip(`mist · ${summary}${queued ? ` · 낙서 ${queued}개 와 있어요` : ''}`);
    const menu = Menu.buildFromTemplate([
      { label: `그리기   ${SHORTCUT_LABEL}`, click: startDraw, enabled: hasProfile() },
      { type: 'separator' },
      ...(appStatus ? [{ label: appStatus, enabled: false }] : []),
      ...(roomLines.length ? roomLines : [{ label: '방 설정이 필요해요', enabled: false }]),
      { type: 'separator' },
      { label: '지난 낙서 보기…', click: openHistory, enabled: hasProfile() },
      { label: queued ? `방해 금지 (낙서 ${queued}개 와 있어요)` : '방해 금지', type: 'checkbox', checked: !!config.dnd, click: mi => setDnd(mi.checked) },
      { label: '도착 소리', type: 'checkbox', checked: config.sound !== false, click: mi => { config.sound = mi.checked; saveConfig(); toOverlay('prefs', prefs()); } },
      { type: 'separator' },
      { label: hasProfile() ? `${config.name} · 방 ${config.rooms.length}개` : '방 없음', enabled: false },
      { label: '방·이름 설정…', click: openSettings },
      {
        label: '로그인할 때 자동 실행', type: 'checkbox',
        checked: app.getLoginItemSettings().openAtLogin,
        click: mi => app.setLoginItemSettings({ openAtLogin: mi.checked })
      },
      { type: 'separator' },
      { label: '종료', role: 'quit' }
    ]);
    menu.on('menu-will-show', rememberTraySpot);
    tray.setContextMenu(menu);
  }

  // 방해 금지: 낙서는 계속 받지만 화면에 띄우지 않고 모아 뒀다가, 끄면 차례로 보여줘요
  function setDnd(on) {
    config.dnd = !!on; saveConfig();
    sendAll({ type: 'status', dnd: config.dnd });
    toOverlay('prefs', prefs());
    updateTray();
  }
  function showQueued(n) {
    queued = n;
    if (!tray) return;
    if (process.platform === 'darwin') tray.setTitle(n ? String(n) : '');   // 메뉴 막대 아이콘 옆에 숫자
    updateTray();
  }

  // macOS 26에선 메뉴 막대 아이콘 위치를 앱에 알려 주지 않아요(getBounds가 엉뚱한 값을 줘요).
  // 그래서 아이콘을 눌러 메뉴를 열 때의 마우스 위치를 '화면 오른쪽 끝에서 얼마나 떨어져 있는지'로 기억해 둬요
  function rememberTraySpot() {
    if (process.platform !== 'darwin') return;
    const p = screen.getCursorScreenPoint(), d = screen.getDisplayNearestPoint(p);
    const barH = (d.workArea.y - d.bounds.y) || 24;
    if (p.y - d.bounds.y > barH + 4) return;            // 메뉴 막대 안에서 연 게 아니면 무시
    const right = d.bounds.x + d.bounds.width - p.x;
    if (right > 0 && right !== config.trayRight) { config.trayRight = right; saveConfig(); }
  }

  function trayIcon() {
    if (process.platform === 'darwin') {
      // Mac 메뉴 막대: mist 로고의 m만 떼서, 다른 아이콘들처럼 흰색(밝은 화면에선 검은색)으로 자동으로 보여요
      const img = nativeImage.createFromPath(path.join(__dirname, 'assets', 'trayTemplate.png'));
      img.setTemplateImage(true);
      return img;
    }
    // 윈도우 작업 표시줄: 시작 화면에서 날아오는 것과 같은 하늘색 m
    return nativeImage.createFromPath(path.join(__dirname, 'assets', 'tray-win.png'));
  }
  let trayShown = false;
  function showTrayIcon() {
    if (trayShown || !tray) return;
    trayShown = true;
    tray.setImage(trayIcon());
  }

  function createTray() {
    // 처음엔 같은 크기의 투명한 그림으로 자리만 잡아 두고, 시작 애니메이션의 m이 도착하면 진짜 아이콘을 보여 줘요
    const [w, h] = process.platform === 'darwin' ? [22, 18] : [16, 16];
    tray = new Tray(nativeImage.createFromBitmap(Buffer.alloc(w * h * 4), { width: w, height: h }));
    if (process.platform === 'win32') tray.on('click', startDraw);
    updateTray();
  }

  /* ---------- 화면과 통신 ---------- */
  const fromApp = e => e.sender === overlay?.webContents || e.sender === settingsWin?.webContents;

  ipcMain.handle('get-profile', e => fromApp(e) ? {
    name: config.name || '', rooms: config.rooms.map(r => ({ code: r.code, label: r.label || '' })), shortcut: SHORTCUT_LABEL, max: MAX_ROOMS
  } : null);

  ipcMain.handle('set-profile', (e, p) => {
    if (!fromApp(e)) return { ok: false };
    const name = String(p?.name || '').trim().slice(0, 20);
    if (!name) return { ok: false, error: '이름을 입력하세요' };
    const list = Array.isArray(p?.rooms) ? p.rooms : [];
    const rooms = [];
    for (const r of list) {
      const code = String(r?.code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
      if (!ROOM_RE.test(code)) return { ok: false, error: '방 코드는 영문·숫자 6~12자예요' };
      if (rooms.some(x => x.code === code)) continue;
      rooms.push({ code, label: String(r?.label || '').trim().slice(0, 12) });
    }
    if (!rooms.length) return { ok: false, error: '방을 하나 이상 넣어 주세요' };
    if (rooms.length > MAX_ROOMS) return { ok: false, error: `방은 ${MAX_ROOMS}개까지 넣을 수 있어요` };
    const nameChanged = name !== config.name;
    config.name = name; config.rooms = rooms; saveConfig();
    syncRooms(nameChanged);   // 이름이 바뀌면 전부 다시 들어가요
    return { ok: true };
  });

  ipcMain.handle('send', async (e, p) => {
    if (e.sender !== overlay?.webContents) return { ok: false };
    const d = p?.d, aspect = p?.aspect;
    const to = typeof p?.to === 'string' && /^[A-Za-z0-9_-]{1,20}$/.test(p.to) ? p.to : undefined;
    if (typeof d !== 'string' || d.length < 3 || d.length > MAX_DATA) return { ok: false, error: '낙서가 너무 커요' };
    if (typeof aspect !== 'number' || !(aspect >= 0.25 && aspect <= 4)) return { ok: false, error: '화면 정보가 이상해요' };
    if (!hasProfile()) return { ok: false, error: '방 설정이 필요해요' };
    const code = config.rooms.some(r => r.code === p?.room) ? p.room : config.rooms[0].code;
    const c = openConn(code);
    if (!c) return { ok: false, error: '그 방 서버에 연결되어 있지 않아요' };
    const ref = ++refSeq;
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        c.pending.delete(ref);
        resolve({ ok: false, error: '서버가 응답하지 않아요. 잠시 후 다시 보내주세요' });
      }, SEND_TIMEOUT);
      c.pending.set(ref, r => { clearTimeout(timer); resolve(r); });
      c.ws.send(JSON.stringify({ type: 'doodle', ref, d, aspect, to }));
    });
  });

  // 지난 낙서: 방마다 최근 낙서 목록
  ipcMain.handle('get-history', async e => {
    if (e.sender !== historyWin?.webContents) return null;
    const rooms = await Promise.all(config.rooms.map(async r => ({
      code: r.code, label: labelOf(r.code), online: !!openConn(r.code), items: await fetchHistory(conns.get(r.code))
    })));
    return { rooms, many: many() };
  });
  // 지난 낙서 하나를 화면에 다시 보여줘요
  ipcMain.on('replay', (e, m) => {
    if (e.sender !== historyWin?.webContents || typeof m?.d !== 'string' || m.d.length > MAX_DATA) return;
    toOverlay('doodle', { id: typeof m.id === 'string' ? m.id : null, name: String(m.name || ''), d: m.d, aspect: m.aspect,
      room: m.room, label: many() ? labelOf(m.room) : '', replay: true });
  });

  // 사진 고르기: 받은 파일을 그대로 넘기고, 브라우저가 못 여는 형식(HEIC 등)은 JPEG로 바꿔서 넘겨요
  ipcMain.handle('pick-photo', async e => {
    if (e.sender !== overlay?.webContents || !drawing) return { ok: false };
    const r = await dialog.showOpenDialog(overlay, {
      title: '보낼 사진 고르기', properties: ['openFile'],
      filters: [{ name: '사진', extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'heic', 'heif', 'tif', 'tiff'] }]
    });
    if (r.canceled || !r.filePaths[0]) return { ok: false };
    const file = r.filePaths[0];
    try {
      if (fs.statSync(file).size > MAX_PHOTO_FILE) return { ok: false, error: '사진 파일이 너무 커요 (40MB까지)' };
      const mime = PHOTO_MIME[path.extname(file).slice(1).toLowerCase()];
      if (mime) return { ok: true, src: `data:${mime};base64,${fs.readFileSync(file).toString('base64')}` };
      const img = nativeImage.createFromPath(file);
      if (img.isEmpty()) return { ok: false, error: '이 사진은 열 수 없어요' };
      return { ok: true, src: `data:image/jpeg;base64,${img.toJPEG(90).toString('base64')}` };
    } catch {
      return { ok: false, error: '사진을 읽지 못했어요' };
    }
  });

  ipcMain.handle('paste-photo', e => {
    if (e.sender !== overlay?.webContents || !drawing) return { ok: false };
    const img = clipboard.readImage();
    if (img.isEmpty()) return { ok: false };
    return { ok: true, src: img.toDataURL() };
  });

  ipcMain.handle('prepare-show', e => {
    // 받은 낙서는 마우스가 있는 모니터에 띄워요 (그리는 중이면 그 화면 그대로)
    if (e.sender === overlay?.webContents && !drawing) moveOverlayTo(cursorDisplay());
  });
  ipcMain.handle('get-prefs', e => {
    if (e.sender !== overlay?.webContents) return null;
    setTimeout(sendMembers, 0);
    return prefs();
  });
  ipcMain.on('react', (e, r) => {
    const c = openConn(r?.room);
    if (e.sender !== overlay?.webContents || !c) return;
    if (typeof r?.id === 'string' && typeof r?.emoji === 'string') c.ws.send(JSON.stringify({ type: 'react', id: r.id.slice(0, 64), emoji: r.emoji }));
  });
  ipcMain.on('queue-count', (e, n) => { if (e.sender === overlay?.webContents) showQueued(Math.max(0, Math.min(99, n | 0))); });
  // 리액션 버튼 위에 마우스가 올라가면 그 순간만 클릭을 받아요
  ipcMain.on('mouse-capture', (e, on) => {
    if (e.sender !== overlay?.webContents || drawing) return;
    overlay.setIgnoreMouseEvents(!on, { forward: true });
  });
  ipcMain.on('end-draw', e => { if (e.sender === overlay?.webContents) endDraw(); });
  ipcMain.on('close-settings', e => { if (e.sender === settingsWin?.webContents) settingsWin.close(); });

  /* ---------- 시작 ---------- */
  app.on('second-instance', openSettings);
  app.on('window-all-closed', () => { /* 트레이에 남아 있어요 */ });
  app.on('will-quit', () => { globalShortcut.unregisterAll(); for (const c of [...conns.values()]) closeRoom(c); });

  app.whenReady().then(async () => {
    if (process.platform === 'darwin') app.dock?.hide();
    if (process.platform === 'win32') app.setAppUserModelId('studio.n.mist');
    createOverlay();
    createTray();
    if (!globalShortcut.register(SHORTCUT, startDraw)) {
      console.error('단축키 등록 실패:', SHORTCUT);
      setStatus(`${SHORTCUT_LABEL} 단축키를 다른 앱이 쓰고 있어요`);
    }
    screen.on('display-removed', () => { if (!drawing) moveOverlayTo(cursorDisplay()); });
    // 컴퓨터가 잠자기에서 깨어나면 바로 다시 연결해요
    powerMonitor.on('resume', () => { for (const c of conns.values()) connect(c); });
    syncRooms();
    showSplash(() => { if (!hasProfile()) openSettings(); });
  });
}
