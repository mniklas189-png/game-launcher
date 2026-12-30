'use strict';
const { app, BrowserWindow, ipcMain, shell, dialog, Menu, Notification } = require('electron');
const path = require('node:path');
const fsp = require('node:fs/promises');
const { Library } = require('./core/library');
const { exists } = require('./core/util');

const config = process.env.GAME_LAUNCHER_HOME || path.join(app.getPath('appData'), 'game-launcher');
app.setPath('userData', path.join(config, 'electron'));
app.setName('Game Launcher');
if (process.platform === 'linux') app.setDesktopName?.('game-launcher.desktop');

let win, lib, launcherUpdate = null;
const send = (name, data) => { if (win && !win.isDestroyed()) win.webContents.send(name, data); };
const state = () => ({ ...lib.snapshot(), launcherVersion: app.getVersion(), launcherUpdate });
const web = (url) => { if (/^https:\/\//.test(url)) return shell.openExternal(url); };

const actions = {
  state,
  refresh: () => lib.refresh({ force: true }),
  // Aufträge laufen im Hintergrund weiter; Fehler stehen danach beim Spiel
  install: (id) => { queue(id, 'install'); }, update: (id) => { queue(id, 'update'); }, repair: (id) => { queue(id, 'repair'); }, uninstall: (id) => { queue(id, 'uninstall'); },
  updateAll: () => { for (const g of lib.snapshot().games) if (g.status === 'update' && !g.foreign && !g.local && !g.running && !g.hidden) queue(g.id, 'update'); },
  pause: (id) => lib.pause(id),
  play: async (id) => { const r = await lib.start(id); if (r.open) await web(r.open); },
  kill: (id) => lib.kill(id),
  openOwn: (id) => lib.openOwn(id),
  folder: async (id) => { const g = lib.view(lib.get(id)); if (g.dir) await shell.openPath(g.dir); },
  log: async (id) => {
    const file = path.join(config, 'logs', `${lib.get(id).id}.log`);
    if (await exists(file)) return shell.openPath(file);
    throw new Error('Es gibt noch kein Protokoll. Es entsteht beim ersten Start.');
  },
  page: (id) => { const g = lib.get(id); if (g.repo) return web(`https://github.com/${g.repo}`); },
  download: (id) => { const g = lib.get(id); if (g.repo) return web(`https://github.com/${g.repo}/releases/latest`); },
  link: (url) => web(String(url)),
  hide: (id, on) => lib.set({ hidden: on ? [...new Set([...lib.settings.hidden, id])] : lib.settings.hidden.filter((x) => x !== id) }),
  add: (repo) => lib.add(repo),
  drop: (id) => lib.drop(id),
  setting: (name, value) => { if (name === 'autoUpdate' || name === 'useLogin') return lib.set({ [name]: !!value }); },
  // Hintergrund eines Spiels: eines der vorhandenen Bilder, ein eigenes oder wieder der Standard
  picture: async (id, value) => {
    const g = lib.view(lib.get(id)), { [id]: _, ...rest } = lib.settings.pictures;
    if (value === null) return lib.set({ pictures: rest });
    if ([g.art, g.cover, g.own, ...g.shots].includes(value) && value) return lib.set({ pictures: { ...rest, [id]: value } });
  },
  ownPicture: async (id) => {
    const g = lib.get(id), r = await dialog.showOpenDialog(win, { title: `Bild für ${g.title}`, properties: ['openFile'], filters: [{ name: 'Bilder', extensions: ['jpg', 'jpeg', 'png', 'webp'] }] });
    if (r.canceled) return;
    const file = path.join(config, 'bilder', `eigen-${g.id}-${Date.now()}${path.extname(r.filePaths[0]).toLowerCase()}`), old = lib.settings.ownPictures[id];
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.copyFile(r.filePaths[0], file);
    await lib.set({ ownPictures: { ...lib.settings.ownPictures, [id]: file }, pictures: { ...lib.settings.pictures, [id]: file } });
    if (old) await fsp.rm(old, { force: true });
  },
  minimize: () => win.minimize(), maximize: () => { if (win.isMaximized()) win.unmaximize(); else win.maximize(); }, close: () => win.close(),
  library: async () => {
    if (lib.jobs.length) throw new Error('Bitte warte, bis alle Downloads fertig sind.');
    const r = await dialog.showOpenDialog(win, { title: 'Ordner für neue Spiele', defaultPath: lib.settings.library, properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled) return;
    await fsp.access(r.filePaths[0], fsp.constants.W_OK).catch(() => { throw new Error('In diesen Ordner kann nicht geschrieben werden.'); });
    // Schon installierte Spiele bleiben nur dann in der Liste, wenn ihr Ordner bleibt
    if (lib.snapshot().games.some((g) => g.version && !g.adopted && !g.local && !g.foreign)) throw new Error('Es sind noch Spiele im bisherigen Ordner installiert. Bitte zuerst deinstallieren oder den Ordner samt Inhalt selbst verschieben und danach neu wählen.');
    await lib.set({ library: r.filePaths[0] });
  },
  restart: () => { if (launcherUpdate) require('electron-updater').autoUpdater.quitAndInstall(); },
};

function queue(id, kind) {
  lib.enqueue(id, kind).then(() => {
    if (kind !== 'uninstall' && win && !win.isFocused() && Notification.isSupported()) new Notification({ title: lib.get(id).title, body: kind === 'install' ? 'Installiert und startbereit.' : 'Auf dem neuesten Stand.' }).show();
  }, () => {});
}

ipcMain.handle('do', async (e, name, ...args) => {
  if (e.senderFrame !== win?.webContents.mainFrame || !Object.hasOwn(actions, name)) return { error: 'Unbekannter Befehl.' };
  try { return { value: await actions[name](...args) }; } catch (err) { return { error: err.message }; }
});

function open() {
  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 820, minHeight: 560, show: false, frame: false, backgroundColor: '#0b0c0e', title: 'Game Launcher',
    icon: path.join(__dirname, '../assets/icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => { web(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('close', (e) => {
    if (!lib.active || lib.active.kind === 'uninstall') return;
    const n = dialog.showMessageBoxSync(win, { type: 'question', message: 'Es läuft noch ein Download.', detail: 'Er wird angehalten und geht beim nächsten Mal an derselben Stelle weiter.', buttons: ['Beenden', 'Weiter laden'], defaultId: 1, cancelId: 1 });
    if (n === 1) e.preventDefault(); else for (const j of [...lib.jobs]) lib.pause(j.id);
  });
  win.loadFile(path.join(__dirname, 'ui/index.html'));
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.on('window-all-closed', () => app.quit());
  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null);
    lib = new Library({ config });
    await lib.init();
    let soon = null;
    lib.on('change', () => { soon ??= setTimeout(() => { soon = null; send('state', state()); }, 30); });
    lib.on('progress', (p) => { send('progress', p); win?.setProgressBar(p.total && p.phase === 'download' ? p.done / p.total : 2); });
    lib.on('change', () => { if (!lib.active) win?.setProgressBar(-1); });
    open();
    lib.refresh().catch(() => {});
    setInterval(() => lib.refresh().catch(() => {}), 30 * 60e3);
    const look = async () => { await lib.watch().catch(() => {}); setTimeout(look, win?.isVisible() && !win.isMinimized() ? 4000 : 15000); };
    look();
    if (app.isPackaged) {
      // Holt neue Versionen des Launchers selbst, sobald es dafür Releases auf GitHub gibt
      const { autoUpdater } = require('electron-updater');
      autoUpdater.logger = null;
      autoUpdater.on('error', () => {});
      autoUpdater.on('update-downloaded', (i) => { launcherUpdate = i.version; send('state', state()); });
      autoUpdater.checkForUpdates().catch(() => {});
    }
  });
}
