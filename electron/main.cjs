// electron/main.cjs — Native Windows Desktop Application for Distragent
// - Automatically grants microphone / audioCapture / clipboard permissions for local Distragent (never stuck blocked!)
// - Auto-starts the Distragent local server (:18000) & Laptop GPU Voice tunnel (:18085) if not already running
// - Native dark window, system tray, single-instance lock, and keyboard shortcuts

const { app, BrowserWindow, session, Menu, Tray, shell, nativeTheme, nativeImage, dialog } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const { spawn } = require('node:child_process');

const PORT = Number(process.env.DISTRAGENT_PORT || 18000);
const APP_URL = `http://127.0.0.1:${PORT}`;
const VOICE_PS1 = 'C:\\Users\\pickl\\Documents\\Codex\\2026-12-25\\so-here-s-what-i-ve-2\\outputs\\Start-Laptop-Voice.ps1';

function resolveProjectRoot() {
  const candidates = [
    process.env.DISTRAGENT_ROOT,
    path.resolve(__dirname, '..'),
    path.resolve(process.execPath, '..', '..', '..'),
    'C:\\Users\\pickl\\Distragent',
  ].filter(Boolean);
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, 'server', 'index.cjs'))) return c;
  }
  return 'C:\\Users\\pickl\\Distragent';
}

function findNodeExe() {
  const candidates = [
    path.join(process.env.APPDATA || '', 'fnm', 'aliases', 'default', 'node.exe'),
    path.join(process.env.LOCALAPPDATA || '', 'hermes', 'tools', 'node-26.15.1-win32-x64', 'node.exe'),
    'C:\\Program Files\\nodejs\\node.exe',
  ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return null;
}

const PROJECT_ROOT = resolveProjectRoot();
let mainWindow = null;
let tray = null;
let serverProc = null;
let isQuitting = false;

// Single-instance lock so double-clicking Distragent.exe focuses the existing window
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  process.exit(0);
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

function checkHealth() {
  return new Promise((resolve) => {
    const req = http.get(`${APP_URL}/health`, { timeout: 1200 }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => {
        try {
          const j = JSON.parse(body);
          resolve(j && j.app === 'Distragent');
        } catch {
          resolve(false);
        }
      });
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

function startLaptopVoiceTunnel() {
  if (!fs.existsSync(VOICE_PS1)) return;
  try {
    const child = spawn('powershell.exe', [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', VOICE_PS1, '-Detached',
    ], { windowsHide: true, stdio: 'ignore', detached: true });
    child.unref();
  } catch {}
}

async function ensureBackendRunning() {
  startLaptopVoiceTunnel();
  if (await checkHealth()) return true;

  const serverScript = path.join(PROJECT_ROOT, 'server', 'index.cjs');
  if (!fs.existsSync(serverScript)) {
    throw new Error(`Could not locate Distragent server at ${serverScript}`);
  }

  const nodeExe = findNodeExe();
  if (nodeExe) {
    serverProc = spawn(nodeExe, [serverScript, String(PORT)], {
      cwd: PROJECT_ROOT,
      windowsHide: true,
      stdio: 'ignore',
      detached: false,
    });
  } else {
    // Fallback: run server directly inside Electron's embedded Node runtime
    serverProc = spawn(process.execPath, [serverScript, String(PORT)], {
      cwd: PROJECT_ROOT,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      windowsHide: true,
      stdio: 'ignore',
      detached: false,
    });
  }

  for (let i = 0; i < 40; i++) {
    if (await checkHealth()) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  return await checkHealth();
}

function configurePermissions() {
  const ses = session.defaultSession;
  const ALLOWED = new Set([
    'media',
    'microphone',
    'audioCapture',
    'mediaKeySystem',
    'clipboard-read',
    'clipboard-sanitized-write',
    'notifications',
    'fullscreen',
    'display-capture',
  ]);

  const isLocalOrigin = (url = '') =>
    !url ||
    url.startsWith(`http://127.0.0.1:${PORT}`) ||
    url.startsWith(`http://localhost:${PORT}`) ||
    url.startsWith('file://');

  // Always grant mic/audio permissions automatically for local Distragent
  ses.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const origin = details?.requestingUrl || webContents?.getURL() || '';
    if (ALLOWED.has(permission) && isLocalOrigin(origin)) {
      return callback(true);
    }
    return callback(false);
  });

  ses.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
    if (ALLOWED.has(permission) && isLocalOrigin(requestingOrigin)) {
      return true;
    }
    return false;
  });

  if (typeof ses.setDevicePermissionHandler === 'function') {
    ses.setDevicePermissionHandler((details) => isLocalOrigin(details?.origin));
  }
}

function getIconPath() {
  const candidates = [
    path.join(__dirname, 'icon.ico'),
    path.join(__dirname, 'icon.png'),
    path.join(PROJECT_ROOT, 'electron', 'icon.ico'),
    path.join(PROJECT_ROOT, 'electron', 'icon.png'),
  ];
  return candidates.find((p) => fs.existsSync(p));
}

function buildMenu() {
  const template = [
    {
      label: 'Distragent',
      submenu: [
        { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: () => mainWindow?.reload() },
        { label: 'Force Reload', accelerator: 'CmdOrCtrl+Shift+R', click: () => mainWindow?.webContents.reloadIgnoringCache() },
        {
          label: 'Open in Default Browser',
          click: () => shell.openExternal(APP_URL),
        },
        { type: 'separator' },
        {
          label: 'Toggle Developer Tools',
          accelerator: 'CmdOrCtrl+Shift+I',
          click: () => mainWindow?.webContents.toggleDevTools(),
        },
        { type: 'separator' },
        {
          label: 'Quit Distragent',
          accelerator: 'CmdOrCtrl+Q',
          click: () => { isQuitting = true; app.quit(); },
        },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function setupTray() {
  const iconPath = getIconPath();
  if (!iconPath) return;
  try {
    const img = nativeImage.createFromPath(iconPath);
    tray = new Tray(img);
    tray.setToolTip('Distragent — Local 3-GPU Syndicate');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Show Distragent', click: () => { mainWindow?.show(); mainWindow?.focus(); } },
      { label: 'Open in Browser', click: () => shell.openExternal(APP_URL) },
      { type: 'separator' },
      { label: 'Quit', click: () => { isQuitting = true; app.quit(); } },
    ]));
    tray.on('click', () => {
      if (!mainWindow) return;
      if (mainWindow.isVisible()) mainWindow.focus();
      else mainWindow.show();
    });
  } catch {}
}

function createWindow() {
  nativeTheme.themeSource = 'dark';
  const iconPath = getIconPath();

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 980,
    minHeight: 660,
    title: 'Distragent',
    icon: iconPath,
    backgroundColor: '#171717',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    mainWindow.focus();
  });

  // Open external links in the user's browser instead of navigating away from Distragent
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (!url.startsWith(APP_URL)) {
      shell.openExternal(url);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.loadURL(APP_URL);
}

app.whenReady().then(async () => {
  app.setAppUserModelId('com.distragent.desktop');
  configurePermissions();
  buildMenu();
  setupTray();

  try {
    const ok = await ensureBackendRunning();
    if (!ok) {
      dialog.showErrorBox('Distragent Startup Error', `Local server on ${APP_URL} did not respond in time.`);
    }
  } catch (err) {
    dialog.showErrorBox('Distragent Startup Error', err.message);
  }

  createWindow();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    isQuitting = true;
    app.quit();
  }
});

app.on('before-quit', () => {
  isQuitting = true;
  // Leave serverProc alive if user wants remote tunnel/API to persist, or kill if we started it:
  // Leaving serverProc running allows instant reopen & uninterrupted remote tunnel sessions.
});
