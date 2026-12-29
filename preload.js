const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('mist', {
  platform: process.platform,
  getProfile: () => ipcRenderer.invoke('get-profile'),
  setProfile: p => ipcRenderer.invoke('set-profile', p),
  closeSettings: () => ipcRenderer.send('close-settings'),
  send: p => ipcRenderer.invoke('send', p),
  pickPhoto: () => ipcRenderer.invoke('pick-photo'),
  pastePhoto: () => ipcRenderer.invoke('paste-photo'),
  prepareShow: () => ipcRenderer.invoke('prepare-show'),
  endDraw: () => ipcRenderer.send('end-draw'),
  onDoodle: fn => ipcRenderer.on('doodle', (_e, m) => fn(m)),
  onDrawMode: fn => ipcRenderer.on('draw-mode', (_e, on) => fn(on)),
  getPrefs: () => ipcRenderer.invoke('get-prefs'),
  onPrefs: fn => ipcRenderer.on('prefs', (_e, p) => fn(p)),
  onMembers: fn => ipcRenderer.on('members', (_e, m) => fn(m)),
  onReact: fn => ipcRenderer.on('react', (_e, r) => fn(r)),
  react: (room, id, emoji) => ipcRenderer.send('react', { room, id, emoji }),
  getHistory: () => ipcRenderer.invoke('get-history'),
  replay: m => ipcRenderer.send('replay', m),
  onHistoryRefresh: fn => ipcRenderer.on('history-refresh', () => fn()),
  queueCount: n => ipcRenderer.send('queue-count', n),
  mouseCapture: on => ipcRenderer.send('mouse-capture', on)
});
