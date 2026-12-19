'use strict';

const { app, BrowserWindow, ipcMain, Tray, Menu, shell, nativeImage, dialog, session } = require('electron');
const path = require('path');
const fs = require('fs');
/* Electron 给 fs 打了 asar 补丁：会把 app.asar 当成目录读，复制内置程序时必须用未打补丁的 fs */
let ofs = fs;
try { ofs = require('original-fs'); } catch (e) { ofs = fs; }
const net = require('net');
const http = require('http');
const https = require('https');
const os = require('os');
const { spawn, execFile } = require('child_process');

const APP_ROOT = path.dirname(path.dirname(__dirname));
const ICON_PATH = path.join(__dirname, 'renderer', 'assets', 'icon.png');
const CONFIG_PATH = path.join(app.getPath('userData'), 'config.json');
const USER_DIR = app.getPath('userData');
const ICON_DIR = path.join(USER_DIR, 'icons');
const VENDOR_DIR = path.join(APP_ROOT, 'vendor');
const VENDOR_TV = path.join(VENDOR_DIR, 'libretv');
const UPDATE_FEED_DEFAULT = path.join(APP_ROOT, 'updates', 'manifest.json');
const MODULE_FEED_DIR = path.join(APP_ROOT, 'updates', 'modules');

// 四个内置程序：整包放在 vendor 下，ARCA 直接跑内置副本，不依赖外部安装
const { CATALOG, NODE_RUNTIME, VC_RUNTIME_URLS } = require('./catalog');

const CATALOG_BY_KEY = {};
for (const s of CATALOG) CATALOG_BY_KEY[s.key] = s;

// 只有 app 类模块有 vendor 目录；影视是 server 类，装在 vendor\libretv\app
const VENDOR_BY_KEY = {};
for (const s of CATALOG) {
  if (s.kind === 'app') VENDOR_BY_KEY[s.key] = { slug: s.slug, dir: path.join(VENDOR_DIR, s.slug), exe: s.exe };
}

const SYS32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
const TASKLIST = path.join(SYS32, 'tasklist.exe');
const TASKKILL = path.join(SYS32, 'taskkill.exe');
const POWERSHELL = path.join(SYS32, 'WindowsPowerShell', 'v1.0', 'powershell.exe');

const MODULES = CATALOG.map((s) => ({
  key: s.key, han: s.han, en: s.en, title: s.title, desc: s.desc,
  kind: s.kind, accent: s.accent, elevate: !!s.elevate,
  slug: s.slug, envNode: !!s.envNode,
  repo: 'https://github.com/' + s.repo, license: s.license,
  approxMB: s.approxMB, sizeNote: s.sizeNote, download: 'https://github.com/' + s.repo
}));

const DEFAULTS = {
  video: {
    dir: VENDOR_TV,
    node: path.join(VENDOR_TV, 'runtime', 'node', 'node.exe'),
    script: path.join(VENDOR_TV, 'app', 'server.js'),
    cwd: path.join(VENDOR_TV, 'app'),
    port: 8080,
    host: '127.0.0.1',
    password: 'libretv'
  },
  apps: {
    music: path.join(VENDOR_BY_KEY.music.dir, VENDOR_BY_KEY.music.exe),
    files: path.join(VENDOR_BY_KEY.files.dir, VENDOR_BY_KEY.files.exe),
    speed: path.join(VENDOR_BY_KEY.speed.dir, VENDOR_BY_KEY.speed.exe),
    tune: path.join(VENDOR_BY_KEY.tune.dir, VENDOR_BY_KEY.tune.exe)
  },
  web: {},
  extra: [],
  hidden: [],
  appUseBundled: { music: true, files: true, speed: true, tune: true },
  autoStart: { video: false, music: false, files: false, speed: false, tune: false },
  modUpdates: {},
  think: { apiKey: '', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  lang: '',
  net: { at: '', best: '', results: [] },
  update: { feed: UPDATE_FEED_DEFAULT, autoCheck: true, lastCheck: '', lastVersion: '', latest: '', hasUpdate: false, notes: '', url: '', error: '' }
};

let config = loadConfig();
let win = null;
let tray = null;
let server = null;
let serverLog = [];
let selftestDone = false;
let updating = false;

/* ---------- 思索：决策轨迹 + AI 接入 ---------- */
const installJobs = {};
const thinkLog = [];
let thinkSeq = 0;

function think (line, level) {
  const item = { id: ++thinkSeq, t: Date.now(), level: level || 'info', line: String(line) };
  thinkLog.push(item);
  if (thinkLog.length > 160) thinkLog.shift();
  if (win && !win.isDestroyed()) win.webContents.send('think:line', item);
  return item;
}

function emitInstall (key) {
  const j = installJobs[key];
  if (!j) return;
  if (win && !win.isDestroyed()) win.webContents.send('install:status', Object.assign({ key }, j));
}

function loadConfig () {
  const base = JSON.parse(JSON.stringify(DEFAULTS));
  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    base.video = Object.assign(base.video, raw.video || {});
    base.apps = Object.assign(base.apps, raw.apps || {});
    base.web = Object.assign(base.web, raw.web || {});
    base.autoStart = Object.assign(base.autoStart, raw.autoStart || {});
    if (raw.appUseBundled) base.appUseBundled = Object.assign(base.appUseBundled, raw.appUseBundled);
    if (raw.modUpdates && typeof raw.modUpdates === 'object') base.modUpdates = raw.modUpdates;
    if (raw.think && typeof raw.think === 'object') base.think = Object.assign(base.think, raw.think);
    if (typeof raw.lang === 'string') base.lang = raw.lang;
    if (raw.net && typeof raw.net === 'object') base.net = Object.assign(base.net, raw.net);
    base.update = Object.assign(base.update, raw.update || {});
    if (Array.isArray(raw.extra)) base.extra = raw.extra;
    if (Array.isArray(raw.hidden)) base.hidden = raw.hidden.filter((k) => !!CATALOG_BY_KEY[k]);
  } catch (e) { /* 首次运行，用默认值 */ }

  // 安装器写入的语言标记：用户没在应用内改过语言时，继承安装时选的
  if (!base.lang) {
    try {
      const marker = fs.readFileSync(path.join(path.dirname(process.execPath), 'lang.ini'), 'utf8').trim();
      if (marker === 'en' || marker === 'zh-CN') base.lang = marker;
    } catch (e) { /* 没有标记就跟随系统 */ }
  }

  // 内置影视目录优先：外部 LibreTV 若不存在，自动回落到自带副本
  if (!fs.existsSync(base.video.node) || !fs.existsSync(base.video.script)) {
    if (fs.existsSync(path.join(VENDOR_TV, 'app', 'server.js'))) {
      base.video.dir = VENDOR_TV;
      base.video.node = path.join(VENDOR_TV, 'runtime', 'node', 'node.exe');
      base.video.script = path.join(VENDOR_TV, 'app', 'server.js');
      base.video.cwd = path.join(VENDOR_TV, 'app');
    }
  }

  // 四个内置程序：默认跑 vendor 里的内置副本；用户显式指定外部路径后（appUseBundled=false）才用外部
  for (const key of Object.keys(VENDOR_BY_KEY)) {
    const b = VENDOR_BY_KEY[key];
    const bundledExe = path.join(b.dir, b.exe);
    if (fs.existsSync(bundledExe) && base.appUseBundled[key] !== false) {
      base.apps[key] = bundledExe;
    } else if (!base.apps[key] || !fs.existsSync(base.apps[key])) {
      if (fs.existsSync(bundledExe)) base.apps[key] = bundledExe;
    }
  }

  // 更新源：配置里的本机清单不存在时（比如目录被整体搬到别的盘）回落到默认位置
  if (base.update && base.update.feed && !/^https?:\/\//i.test(base.update.feed) && !fs.existsSync(base.update.feed)) {
    base.update.feed = UPDATE_FEED_DEFAULT;
  }
  return base;
}

function saveConfig () {
  try {
    fs.mkdirSync(path.dirname(CONFIG_PATH), { recursive: true });
    fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2), 'utf8');
    return true;
  } catch (e) {
    return false;
  }
}

/* ---------- 模块清单（内置 + 用户添加） ---------- */

function moduleList () {
  const builtin = MODULES
    .filter((m) => !(config.hidden || []).includes(m.key))
    .map((m) => Object.assign({}, m, { extra: false }));
  const extras = (config.extra || []).map((x) => {
    const about = x.about || null;
    const fullDesc = (about && (about.descZh || about.desc)) ? String(about.descZh || about.desc) : '';
    const shortDesc = fullDesc
      ? (fullDesc.length > 160 ? fullDesc.slice(0, 160).replace(/\s+\S*$/, '') + '…' : fullDesc)
      : (x.desc || (x.type === 'web' ? '自定义网页模块：在窗口内直接打开' : '自定义程序模块：由 ARCA 拉起并托管状态'));
    return {
      key: x.key,
      han: '',
      en: x.en || x.name,
      title: x.name,
      desc: shortDesc,
      kind: x.type === 'web' ? 'web' : 'app',
      extra: true,
      elevate: !!x.elevate,
      repo: x.repo || '',
      license: (about && about.license) ? String(about.license) : (x.license || ''),
      version: x.version || '',
      addedAt: x.addedAt || '',
      about,
      icon: path.join(ICON_DIR, x.key + '.png')
    };
  });
  return builtin.concat(extras);
}

function moduleByKey (key) {
  return moduleList().find((m) => m.key === key);
}

function exeOf (m) {
  if (!m) return '';
  if (m.kind === 'server') return config.video.dir;
  if (m.kind === 'web') return config.web[m.key] || '';
  return config.apps[m.key] || '';
}

/* ---------- 内置副本信息 ---------- */

function bundledInfo (key) {
  const metaOf = (dir) => {
    for (const n of ['arca-module.json', 'quinque-module.json']) {
      try { return JSON.parse(fs.readFileSync(path.join(dir, n), 'utf8')); } catch (e) {}
    }
    return {};
  };
  if (key === 'video') {
    const dir = path.join(VENDOR_TV, 'app');
    const script = path.join(dir, 'server.js');
    if (!fs.existsSync(script)) return null;
    const meta = metaOf(dir);
    return {
      slug: 'libretv', name: meta.name || 'LibreTV', dir, exe: script,
      version: String(meta.version || ''), source: String(meta.source || ''),
      repo: String(meta.repo || 'https://github.com/LibreSpark/LibreTV'),
      feed: path.join(MODULE_FEED_DIR, 'libretv.json')
    };
  }
  const b = VENDOR_BY_KEY[key];
  if (!b) return null;
  const dir = b.dir;
  const exe = path.join(dir, b.exe);
  if (!fs.existsSync(exe)) return null;
  const meta = metaOf(dir);
  return {
    slug: b.slug,
    name: meta.name || '',
    dir,
    exe,
    version: String(meta.version || ''),
    source: String(meta.source || ''),
    repo: String(meta.repo || ''),
    feed: path.join(MODULE_FEED_DIR, b.slug + '.json')
  };
}

function isBundledExe (key) {
  const info = bundledInfo(key);
  if (!info) return false;
  if (key === 'video') return path.resolve(config.video.dir || '').toLowerCase() === path.resolve(VENDOR_TV).toLowerCase();
  const exe = config.apps[key] || '';
  return path.resolve(exe).toLowerCase() === path.resolve(info.exe).toLowerCase();
}

/* ---------- 状态探测 ---------- */

function imageName (exePath) {
  return path.basename(exePath || '').toLowerCase();
}

function tasklistHas (exePath) {
  return new Promise((resolve) => {
    const name = imageName(exePath);
    if (!name) return resolve(false);
    execFile(TASKLIST, ['/FI', `IMAGENAME eq ${name}`, '/NH'], { windowsHide: true }, (err, stdout) => {
      if (err) return resolve(false);
      resolve(String(stdout).toLowerCase().includes(name));
    });
  });
}

function portOpen (host, port, timeout = 800) {
  return new Promise((resolve) => {
    const sock = net.connect({ host, port });
    const done = (v) => { try { sock.destroy(); } catch (e) {} resolve(v); };
    sock.setTimeout(timeout);
    sock.on('connect', () => done(true));
    sock.on('timeout', () => done(false));
    sock.on('error', () => done(false));
  });
}

async function buildState () {
  const videoUp = await portOpen(config.video.host, config.video.port);
  const serverState = videoUp
    ? (server ? 'running' : 'external')
    : (server ? 'starting' : 'stopped');

  const modules = [];
  for (const m of moduleList()) {
    let status = 'stopped';
    let exists = true;
    if (m.kind === 'server') {
      exists = fs.existsSync(config.video.node) && fs.existsSync(config.video.script);
      status = exists ? serverState : 'missing';
    } else if (m.kind === 'web') {
      status = 'web';
      exists = !!(config.web[m.key] || '').trim();
    } else {
      const exe = config.apps[m.key];
      exists = !!(exe && fs.existsSync(exe));
      status = exists ? ((await tasklistHas(exe)) ? 'running' : 'stopped') : 'missing';
    }
    let iconData = '';
    if (m.icon && fs.existsSync(m.icon)) {
      try { iconData = 'data:image/png;base64,' + fs.readFileSync(m.icon).toString('base64'); } catch (e) { iconData = ''; }
    }
    const bundled = bundledInfo(m.key);
    const mu = (config.modUpdates || {})[m.key] || null;
    const spec = CATALOG_BY_KEY[m.key] || null;
    const itemExe = exeOf(m);
    const bundledExtra = !!(m.extra && itemExe && path.resolve(itemExe).toLowerCase().startsWith(path.resolve(VENDOR_DIR).toLowerCase() + path.sep));
    modules.push(Object.assign({}, m, {
      exe: itemExe,
      exists,
      status,
      iconData,
      install: installJobs[m.key] ? Object.assign({}, installJobs[m.key]) : null,
      recommends: !!spec,
      archive: spec ? spec.archive : '',
      sizeNote: spec ? spec.sizeNote : '',
      license: spec ? spec.license : (m.license || ''),
      bundled: !!(bundled && isBundledExe(m.key)),
      bundledExtra,
      bundledVersion: bundled ? bundled.version : '',
      bundledRepo: bundled ? bundled.repo : '',
      modLatest: mu ? String(mu.latest || '') : '',
      modHasUpdate: !!(mu && mu.hasUpdate),
      modCheckedAt: mu ? String(mu.checkedAt || '') : '',
      modError: mu ? String(mu.error || '') : ''
    }));
  }

  return {
    app: { name: 'ARCA', code: 'ALL IN ONE', version: app.getVersion(), runtime: APP_ROOT, updateHasUpdate: !!config.update.hasUpdate, updateLatest: String(config.update.latest || '') },
    modules,
    video: {
      url: `http://${config.video.host}:${config.video.port}`,
      port: config.video.port,
      host: config.video.host,
      password: config.video.password,
      running: videoUp,
      logs: serverLog.slice(-40)
    },
    update: {
      feed: config.update.feed,
      autoCheck: config.update.autoCheck,
      lastCheck: config.update.lastCheck,
      lastVersion: config.update.lastVersion,
      latest: config.update.latest,
      hasUpdate: !!config.update.hasUpdate,
      notes: config.update.notes || '',
      url: config.update.url || '',
      error: config.update.error || ''
    },
    think: { lines: thinkLog.slice(-60), config: config.think },
    lang: effectiveLang(),
    net: config.net || { at: '', best: '', results: [] },
    missing: modules.filter((m) => !m.exists && m.recommends).length,
    hidden: (config.hidden || []).map((k) => {
      const s = CATALOG_BY_KEY[k] || {};
      return { key: k, title: s.title || k, en: s.en || k };
    }),
    installedMB: 0,
    config,
    running: modules.filter((m) => m.status === 'running' || m.status === 'starting' || m.status === 'external').length,
    total: modules.length
  };
}

let pushTimer = null;
function pushState (delay = 0) {
  clearTimeout(pushTimer);
  pushTimer = setTimeout(async () => {
    if (!win || win.isDestroyed()) return;
    win.webContents.send('state', await buildState());
  }, delay);
}

/* ---------- LibreTV 服务 ---------- */

async function startVideo () {
  const v = config.video;
  if (!fs.existsSync(v.node)) return { ok: false, error: `未找到 Node 运行时：${v.node}` };
  if (!fs.existsSync(v.script)) return { ok: false, error: `未找到服务入口：${v.script}` };
  if (await portOpen(v.host, v.port)) return { ok: true, note: '端口已在监听，直接复用' };

  serverLog = [];
  try {
    server = spawn(v.node, [v.script], {
      cwd: v.cwd,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: Object.assign({}, process.env, {
        PORT: String(v.port),
        HOSTNAME: v.host,
        PASSWORD: v.password,
        NODE_ENV: 'production'
      })
    });
  } catch (e) {
    return { ok: false, error: '启动失败：' + e.message };
  }

  const grab = (buf) => {
    const text = String(buf).replace(/\u001b\[[0-9;]*m/g, '');
    serverLog.push(text.trim());
    if (serverLog.length > 60) serverLog.shift();
  };
  server.stdout.on('data', grab);
  server.stderr.on('data', grab);
  server.on('exit', () => { server = null; pushState(); });

  for (let i = 0; i < 60; i++) {
    if (await portOpen(v.host, v.port)) { pushState(); return { ok: true }; }
    await new Promise((r) => setTimeout(r, 400));
  }
  pushState();
  return { ok: false, error: '服务 24 秒内未就绪，请看诊断日志' };
}

function stopVideo () {
  if (!server || !server.pid) return { ok: true };
  const pid = server.pid;
  server = null;
  execFile(TASKKILL, ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
  pushState(300);
  return { ok: true };
}

/* ---------- 原生程序 ---------- */

/* 有些程序把界面拆成独立 exe（例如 Lively 的 Plugins\\UI\\Lively.UI.WinUI.exe），
   启动主程序后再把界面拉起来，不然只会留在托盘/后台。 */
function companionUiExe (exe) {
  const base = path.dirname(exe || '');
  if (!base) return '';
  const names = ['Lively.UI.WinUI.exe'];
  const dirs = [path.join(base, 'Plugins', 'UI'), path.join(base, 'plugins', 'ui'), base];
  for (const d of dirs) {
    for (const n of names) {
      const f = path.join(d, n);
      if (fs.existsSync(f)) return f;
    }
  }
  const uiDir = path.join(base, 'Plugins', 'UI');
  try {
    if (fs.existsSync(uiDir)) {
      const hit = fs.readdirSync(uiDir).find((n) => /\.ui\..*\.exe$/i.test(n));
      if (hit) return path.join(uiDir, hit);
    }
  } catch (e) { /* 忽略 */ }
  return '';
}

function launchCompanionUi (exe) {
  const ui = companionUiExe(exe);
  if (!ui) return;
  setTimeout(() => {
    try {
      // 必须带上界面自己的目录，WinUI 那套 DLL 是按工作目录找的
      spawn(ui, [], { cwd: path.dirname(ui), stdio: 'ignore', detached: true }).unref();
    } catch (e) {
      try { shell.openPath(ui); } catch (err) { /* 忽略 */ }
    }
  }, 12000);
}

function launchApp (key, elevate) {
  const m = moduleByKey(key);
  const exe = config.apps[key];
  if (!m || !exe || !fs.existsSync(exe)) return { ok: false, error: `未找到程序：${exe || '未指定路径'}` };
  if (elevate) {
    try {
      const quoted = exe.replace(/'/g, "''");
      spawn(POWERSHELL, ['-NoProfile', '-WindowStyle', 'Hidden', '-Command',
        `Start-Process -FilePath '${quoted}' -Verb RunAs`], { windowsHide: true, detached: true }).unref();
    } catch (e) {
      return { ok: false, error: e.message };
    }
    setTimeout(() => pushState(), 1800);
    return { ok: true };
  }
  // 走系统 ShellExecute，让程序完全独立于 ARCA 进程，关掉外壳也不会带走它
  shell.openPath(exe).then((errMsg) => {
    if (errMsg) {
      try {
        spawn(exe, [], { cwd: path.dirname(exe), stdio: 'ignore', detached: true }).unref();
      } catch (e) { /* 忽略 */ }
    }
    launchCompanionUi(exe);
    pushState(1500);
  });
  setTimeout(() => pushState(), 1500);
  return { ok: true };
}

function focusApp (key) {
  const exe = config.apps[key];
  if (!exe) return { ok: false };
  const names = [path.basename(exe, path.extname(exe))];
  const ui = companionUiExe(exe);
  if (ui) names.push(path.basename(ui, path.extname(ui)));
  const quoted = names.map((n) => `'${n.replace(/'/g, "''")}'`).join(',');
  const script = `$p = Get-Process -Name ${quoted} -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { (New-Object -ComObject WScript.Shell).AppActivate($p.Id) | Out-Null }`;
  try {
    spawn(POWERSHELL, ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', script], { windowsHide: true });
    return { ok: true };
  } catch (e) { return { ok: false, error: e.message }; }
}

function stopApp (key) {
  const exe = config.apps[key];
  if (!exe) return { ok: true };
  const names = [imageName(exe)];
  const ui = companionUiExe(exe);
  if (ui) names.push(path.basename(ui));
  for (const name of names) {
    execFile(TASKKILL, ['/IM', name, '/T', '/F'], { windowsHide: true }, () => {});
  }
  pushState(400);
  return { ok: true };
}

/* ---------- 用户添加模块 ---------- */

function slugify (name) {
  const base = String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const salt = String(Date.now()).slice(-4);
  return (base || 'mod') + '-' + salt;
}

async function addModule (payload) {
  const type = payload && payload.type === 'web' ? 'web' : 'app';
  const name = String((payload && payload.name) || '').trim();
  if (!name) return { ok: false, error: '请填写模块名称' };

  const key = slugify(name);
  const en = String((payload && payload.en) || '').trim() || name;
  const desc = String((payload && payload.desc) || '').trim();

  if (type === 'app') {
    const exe = String((payload && payload.exe) || '').trim();
    if (!exe || !fs.existsSync(exe)) return { ok: false, error: '请选择一个存在的程序' };
    config.apps[key] = exe;
    try {
      fs.mkdirSync(ICON_DIR, { recursive: true });
      const icon = await app.getFileIcon(exe, { size: 'large' });
      if (!icon.isEmpty()) fs.writeFileSync(path.join(ICON_DIR, key + '.png'), icon.toPNG());
    } catch (e) { /* 图标失败不影响使用 */ }
    config.extra.push({ key, type: 'app', name, en, desc, elevate: !!(payload && payload.elevate) });
  } else {
    const url = String((payload && payload.url) || '').trim();
    if (!/^https?:\/\//i.test(url)) return { ok: false, error: '请填写以 http:// 或 https:// 开头的地址' };
    config.web[key] = url;
    config.extra.push({ key, type: 'web', name, en, desc });
  }

  saveConfig();
  pushState();
  return { ok: true, key };
}

function removeModule (key) {
  const idx = config.extra.findIndex((x) => x.key === key);
  if (idx < 0) return { ok: false, error: '没有这个模块' };
  const item = config.extra[idx];
  config.extra.splice(idx, 1);
  if (item.type === 'web') delete config.web[key];
  else {
    const exe = config.apps[key];
    if (exe && fs.existsSync(exe)) {
      // 用户自己添加的程序，若仍在运行时先结束
      execFile(TASKKILL, ['/IM', imageName(exe), '/T', '/F'], { windowsHide: true }, () => {});
    }
    delete config.apps[key];
  }
  try { fs.unlinkSync(path.join(ICON_DIR, key + '.png')); } catch (e) { /* 忽略 */ }
  saveConfig();
  pushState();
  return { ok: true };
}

/* 推荐工具：没下载的可以暂时从左侧收起，文件不动，设置页可恢复 */
function catalogInstalled (key) {
  if (key === 'video') return fs.existsSync(config.video.node) && fs.existsSync(config.video.script);
  const exe = config.apps[key] || '';
  return !!(exe && fs.existsSync(exe));
}

function hideCatalogModule (key) {
  if (!CATALOG_BY_KEY[key]) return { ok: false, error: '只能收起内置的推荐工具' };
  if (installJobs[key] && installJobs[key].running) return { ok: false, error: '正在下载，等它装完再收起' };
  if (catalogInstalled(key)) return { ok: false, error: '这个工具已经下载好了，不能从列表收起' };
  config.hidden = config.hidden || [];
  if (!config.hidden.includes(key)) config.hidden.push(key);
  saveConfig();
  pushState();
  return { ok: true, hidden: config.hidden.slice() };
}

function restoreCatalogModule (key) {
  config.hidden = config.hidden || [];
  const before = config.hidden.length;
  config.hidden = key ? config.hidden.filter((k) => k !== key) : [];
  if (config.hidden.length === before) return { ok: false, error: '没有可恢复的工具' };
  saveConfig();
  pushState();
  return { ok: true, hidden: config.hidden.slice() };
}

/* 自定义模块：按仓库地址补一份简介（懒加载，成功后写进 config.extra.about） */
async function enrichModuleAbout (key) {
  const x = (config.extra || []).find((v) => v.key === key);
  if (!x) return { ok: false, error: '没有这个模块' };
  let changed = false;
  if (!x.about) {
    if (!x.repo) return { ok: false, error: '这个模块没有来源仓库' };
    const m = /github\.com\/([^/\s]+)\/([^/\s#?]+)/i.exec(x.repo);
    if (!m) return { ok: false, error: '只支持读取 GitHub 仓库简介' };
    const repo = m[1] + '/' + m[2].replace(/\.git$/i, '');
    const r = await readFeed('https://api.github.com/repos/' + repo);
    if (!r.ok) return { ok: false, error: r.error || '读不到仓库信息' };
    const d = r.data || {};
    x.about = {
      desc: String(d.description || ''),
      stars: Number(d.stargazers_count || 0),
      language: String(d.language || ''),
      license: (d.license && d.license.spdx_id) ? String(d.license.spdx_id) : '',
      homepage: String(d.homepage || ''),
      topics: Array.isArray(d.topics) ? d.topics.slice(0, 6).map(String) : [],
      at: new Date().toISOString()
    };
    changed = true;
  }
  const target = targetLang();
  if (/^zh/i.test(target) && x.about.desc && !x.about.descZh && !hasChinese(x.about.desc)) {
    let zh = '';
    const ai = await aiTranslateTexts([x.about.desc], target);
    if (ai && ai[0]) zh = ai[0];
    if (!zh) {
      zh = await Promise.race([
        freeTranslateText(x.about.desc, target).catch(() => ''),
        new Promise((res) => setTimeout(() => res(''), 9000))
      ]);
    }
    if (zh) { x.about.descZh = zh; changed = true; think('已翻译 ' + (x.name || key) + ' 的仓库简介', 'ok'); }
  }
  if (changed) {
    saveConfig();
    pushState();
  }
  return { ok: true, about: x.about };
}

/* ---------- 更新 ---------- */

function cmpVersion (a, b) {
  const pa = String(a || '0').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0').split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    if ((pa[i] || 0) > (pb[i] || 0)) return 1;
    if ((pa[i] || 0) < (pb[i] || 0)) return -1;
  }
  return 0;
}

/* 装/更新成功后立刻把“可更新”标清掉，不等下一轮联网检查 */
function markModuleCurrent (key, version) {
  if (!key) return;
  config.modUpdates = config.modUpdates || {};
  config.modUpdates[key] = {
    latest: String(version || ''),
    hasUpdate: false,
    checkedAt: new Date().toISOString(),
    error: ''
  };
  try { saveConfig(); } catch (e) { /* 写盘失败不影响本次界面 */ }
}

function postJson (url, headers, obj, timeout) {
  return new Promise((resolve) => {
    let body = '';
    try { body = JSON.stringify(obj); } catch (e) { return resolve({ ok: false, error: e.message }); }
    const lib = /^https/i.test(url) ? https : http;
    const req = lib.request(url, {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }, headers || {}),
      timeout: timeout || 45000
    }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c.toString('utf8'); });
      res.on('end', () => {
        try { resolve({ ok: res.statusCode === 200, status: res.statusCode, data: JSON.parse(text), raw: text }); }
        catch (e) { resolve({ ok: false, status: res.statusCode, error: '返回不是 JSON', raw: text.slice(0, 200) }); }
      });
    });
    req.on('error', (e) => resolve({ ok: false, error: e.message }));
    req.on('timeout', () => { try { req.destroy(); } catch (e) {} resolve({ ok: false, error: '请求超时' }); });
    req.write(body);
    req.end();
  });
}

function readFeed (feed) {  return new Promise((resolve) => {
    if (!feed) return resolve({ ok: false, error: '还没有配置更新源' });
    if (/^https?:\/\//i.test(feed)) {
      const lib = feed.toLowerCase().startsWith('https') ? https : http;
      const req = lib.get(feed, { timeout: 12000, headers: { 'User-Agent': 'ARCA/1.1.3', 'Accept': 'application/json' } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          return readFeed(res.headers.location).then(resolve);
        }
        if (res.statusCode !== 200) { res.resume(); return resolve({ ok: false, error: '更新源返回 ' + res.statusCode }); }
        let body = '';
        res.on('data', (c) => { body += c; });
        res.on('end', () => {
          try { resolve({ ok: true, data: JSON.parse(body) }); } catch (e) { resolve({ ok: false, error: '更新源不是合法 JSON' }); }
        });
      });
      req.on('error', (e) => resolve({ ok: false, error: e.message }));
      req.on('timeout', () => { req.destroy(); resolve({ ok: false, error: '连接更新源超时' }); });
      return;
    }
    try {
      const data = JSON.parse(fs.readFileSync(feed, 'utf8'));
      resolve({ ok: true, data });
    } catch (e) {
      resolve({ ok: false, error: '读不到更新清单：' + e.message });
    }
  });
}

/* ---------- 本体更新：以 GitHub Releases 为准 ---------- */
const ARCA_REPO = 'Philip1145/ARCA';
const ARCA_APP_ASSET_RE = /^ARCA-app-.*\.zip$/i;

async function fetchArcaRelease () {
  // 1) GitHub REST API
  const r = await readFeed('https://api.github.com/repos/' + ARCA_REPO + '/releases/latest');
  if (r.ok && r.data && (r.data.tag_name || r.data.name)) {
    const tag = cleanVer(r.data.tag_name || r.data.name || '');
    const assets = Array.isArray(r.data.assets) ? r.data.assets : [];
    const hit = assets.find((a) => ARCA_APP_ASSET_RE.test(String((a && a.name) || '')));
    let url = hit ? String(hit.browser_download_url || '') : '';
    if (!url && tag) url = 'https://github.com/' + ARCA_REPO + '/releases/download/v' + tag + '/ARCA-app-' + tag + '.zip';
    return { ok: true, source: 'api', version: tag, notes: String(r.data.body || '').trim().slice(0, 300), url };
  }
  // 2) API 限流/不通时改读 GitHub 发布页
  const h = await githubHtmlRelease(ARCA_REPO);
  if (h.ok) {
    const tag = cleanVer(h.version || '');
    const hit = (h.assets || []).find((a) => ARCA_APP_ASSET_RE.test(String((a && a.name) || '')));
    const url = hit ? String(hit.browser_download_url || '') : (tag ? 'https://github.com/' + ARCA_REPO + '/releases/download/v' + tag + '/ARCA-app-' + tag + '.zip' : '');
    return { ok: true, source: 'html', version: tag, notes: '', url };
  }
  return { ok: false, error: (r.error || h.error || '无法连接 GitHub') };
}

async function checkUpdate () {
  const current = app.getVersion();
  config.update.lastCheck = new Date().toISOString();
  const rel = await fetchArcaRelease();
  if (!rel.ok || !rel.version) {
    config.update.error = (rel && rel.error) || '检查更新失败';
    saveConfig();
    pushState();
    return { ok: false, error: config.update.error, current };
  }
  const latest = String(rel.version || '');
  const hasUpdate = cmpVersion(latest, current) > 0;
  config.update.latest = latest;
  config.update.hasUpdate = hasUpdate;
  config.update.notes = String(rel.notes || '');
  config.update.url = String(rel.url || '');
  config.update.error = '';
  config.update.lastVersion = latest;
  saveConfig();
  pushState();
  return {
    ok: true,
    current,
    latest,
    hasUpdate,
    notes: config.update.notes,
    url: config.update.url,
    mirrors: (Array.isArray(config.update.mirrors) && config.update.mirrors.length) ? config.update.mirrors.map(String) : DEFAULT_MIRRORS.slice(),
    source: rel.source,
    fetchedAt: config.update.lastCheck
  };
}

const UA = 'ARCA/1.1.10';
const STALL_MS = 15000;
const DEFAULT_MIRRORS = ['https://hk.gh-proxy.com/', 'https://gh-proxy.org/', 'https://gh-proxy.com/', 'https://ghproxy.net/', 'https://ghfast.top/'];
const MIRROR_ALL = DEFAULT_MIRRORS.concat(['']);
const MIRROR_SAMPLE = 'https://github.com/git-for-windows/git/releases/download/v2.47.1.windows.1/Git-2.47.1-64-bit.exe';
let MIRROR_RANK = null;

function mirrorList () {
  const base = (MIRROR_RANK && MIRROR_RANK.length) ? MIRROR_RANK.slice() : DEFAULT_MIRRORS.slice();
  for (const b of MIRROR_ALL) if (base.indexOf(b) < 0) base.push(b);
  return base;
}
function mirrorCandidates (url) {
  const list = mirrorList().map((b) => (b ? b + url : url));
  if (list.indexOf(url) < 0) list.push(url);
  return list;
}
function mirrorLabel (b) {
  return b ? String(b).replace(/^https?:\/\//, '').replace(/\/$/, '') : 'github.com 直连';
}

async function probeGithubSpeed () {
  think('启动测速：比较 GitHub 直连与镜像', 'step');
  const results = await Promise.all(MIRROR_ALL.map(async (b) => {
    const url = b ? b + MIRROR_SAMPLE : MIRROR_SAMPLE;
    const t0 = Date.now();
    const r = await probeSpeed(url, 262144, 7000);
    const ms = Date.now() - t0;
    think('测速 ' + mirrorLabel(b) + '：' + (r.ok ? Math.round(r.kbps) + ' KB/s · ' + ms + 'ms' : '失败'), r.ok ? 'probe' : 'warn');
    return { base: b || 'direct', label: mirrorLabel(b), ok: !!r.ok, kbps: r.ok ? Math.round(r.kbps) : 0, ms, error: r.ok ? '' : (r.error || '') };
  }));
  results.sort((a, b2) => b2.kbps - a.kbps);
  MIRROR_RANK = results.filter((x) => x.ok && x.kbps > 0).map((x) => (x.base === 'direct' ? '' : x.base));
  if (!MIRROR_RANK.length) MIRROR_RANK = DEFAULT_MIRRORS.slice();
  const best = results.filter((x) => x.ok)[0] || null;
  const net = {
    at: new Date().toISOString(),
    best: best ? best.label : '',
    bestKbps: best ? best.kbps : 0,
    slow: !!best && best.kbps < 120,
    results
  };
  config.net = net;
  try { saveConfig(); } catch (e) {}
  if (best) think('测速结论：走 ' + best.label + '（' + best.kbps + ' KB/s）', best.kbps < 800 ? 'warn' : 'ok');
  pushState();
  return net;
}

function followGet (url, headers, hops, onRes, onFail) {
  if (hops > 4) return onFail('重定向过多');
  const lib = /^https/i.test(url) ? https : http;
  let req;
  const fail = (m) => { try { if (req) req.destroy(); } catch (e) {} onFail(m); };
  req = lib.get(url, { headers: Object.assign({ 'User-Agent': UA, 'Accept': '*/*' }, headers || {}) }, (res) => {
    const st = res.statusCode;
    if (st >= 300 && st < 400 && res.headers.location) {
      res.resume();
      return followGet(res.headers.location, headers, hops + 1, onRes, onFail);
    }
    onRes(res, req);
  });
  req.on('error', (e) => onFail(e.message));
  return req;
}

function downloadTo (url, dest, onProgress) {
  return new Promise((resolve) => {
    if (!/^https?:\/\//i.test(url)) {
      try { fs.copyFileSync(url, dest); resolve({ ok: true }); } catch (e) { resolve({ ok: false, error: e.message }); }
      return;
    }
    let settled = false, got = 0, lastTick = 0, f = null, idleTimer = null, resRef = null;
    const done = (o) => {
      if (settled) return;
      settled = true;
      if (idleTimer) clearTimeout(idleTimer);
      try { if (resRef) resRef.destroy(); } catch (e) {}
      try { if (f) f.destroy(); } catch (e) {}
      if (!o.ok) { try { fs.rmSync(dest, { force: true }); } catch (e) {} }
      resolve(o);
    };
    const bump = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => done({ ok: false, error: '下载超时（30 秒没有新数据）' }), 30000);
    };
    bump();
    let started = false;
    const req = followGet(url, null, 0, (res) => {
      resRef = res;
      if (res.statusCode !== 200) { res.resume(); return done({ ok: false, error: '下载失败 ' + res.statusCode }); }
      started = true;
      const total = parseInt(res.headers['content-length'] || '0', 10) || 0;
      const tick = (force) => {
        if (typeof onProgress !== 'function') return;
        const now = Date.now();
        if (!force && now - lastTick < 250) return;
        lastTick = now;
        onProgress(got, total);
      };
      f = fs.createWriteStream(dest);
      f.on('error', (e) => done({ ok: false, error: e.message }));
      res.on('data', (c) => { got += c.length; bump(); tick(false); });
      res.on('aborted', () => done({ ok: false, error: '连接被中断' }));
      res.on('error', () => done({ ok: false, error: '下载流中断' }));
      res.on('close', () => { if (!res.complete) done({ ok: false, error: '连接被中断' }); });
      res.pipe(f);
      f.on('finish', () => f.close(() => {
        tick(true);
        if (total && got !== total) return done({ ok: false, error: '下载不完整（' + got + '/' + total + '）' });
        done({ ok: true, size: got, total });
      }));
    }, (m) => done({ ok: false, error: m }));
    // 超时由 bump 的空闲计时器统一处理（跟着重定向后的真实数据流走）
    if (req && req.on) req.on('error', () => { if (!settled) done({ ok: false, error: '网络连接失败' }); });
    setTimeout(() => { if (!settled && !started) done({ ok: false, error: '连接超时' }); }, 30000);
  });
}

// 只用一小段 Range 请求测速：返回 { ok, kbps, total }
function probeSpeed (url, bytes, ms) {
  return new Promise((resolve) => {
    let settled = false;
    let req;
    const t0 = Date.now();
    const timer = setTimeout(() => { try { if (req) req.destroy(); } catch (e) {} finish({ ok: false, error: 'timeout' }); }, ms || 8000);
    function finish (o) { if (!settled) { settled = true; clearTimeout(timer); resolve(o); } }
    req = followGet(url, { Range: 'bytes=0-' + (bytes - 1) }, 0, (res) => {
      if (res.statusCode !== 200 && res.statusCode !== 206) { res.resume(); return finish({ ok: false, error: 'HTTP ' + res.statusCode }); }
      const cr = String(res.headers['content-range'] || '');
      let total = parseInt(res.headers['content-length'] || '0', 10) || 0;
      const m = cr.match(/\/(\d+)/);
      if (m) total = parseInt(m[1], 10);
      let got = 0;
      res.on('data', (c) => {
        got += c.length;
        if (got >= bytes) {
          const kbps = (got / 1024) / Math.max(0.001, (Date.now() - t0) / 1000);
          try { req.destroy(); } catch (e) {}
          finish({ ok: true, kbps, total });
        }
      });
      res.on('end', () => {
        const kbps = (got / 1024) / Math.max(0.001, (Date.now() - t0) / 1000);
        finish({ ok: got > 0, kbps, total });
      });
      res.on('error', () => finish({ ok: false, error: 'stream' }));
    }, (m2) => finish({ ok: false, error: m2 }));
  });
}

async function rankCandidates (list) {
  const uniq = [];
  for (const u of list) if (u && uniq.indexOf(u) < 0) uniq.push(u);
  const probes = await Promise.all(uniq.map(async (u) => ({ url: u, r: await probeSpeed(u, 262144, 9000) })));
  const okList = probes.filter((p) => p.r.ok).sort((a, b) => b.r.kbps - a.r.kbps);
  const badList = probes.filter((p) => !p.r.ok);
  return okList.map((p) => ({ url: p.url, kbps: Math.round(p.r.kbps), total: p.r.total || 0 }))
    .concat(badList.map((p) => ({ url: p.url, kbps: 0, total: 0 })));
}

function rangeToFile (url, start, end, dest, onProgress, opts) {
  const o = opts || {};
  const append = !!o.append;
  const initial = append ? (Number(o.have) || 0) : 0;
  const want = end - start + 1;
  return new Promise((resolve) => {
    let settled = false, got = 0, f = null, idleTimer = null, resRef = null, reqRef = null;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (idleTimer) clearTimeout(idleTimer);
      try { if (resRef) resRef.destroy(); } catch (e) {}
      try { if (reqRef) reqRef.destroy(); } catch (e) {}
      const finalGot = initial + got;
      // 等文件句柄真正关闭后再返回，下一次续传才能看到已写入的字节
      const doneFile = () => {
        if (finalGot <= 0) { try { fs.rmSync(dest, { force: true }); } catch (e) {} }
        resolve(Object.assign({}, result, { got: finalGot, size: finalGot }));
      };
      if (!f || f.closed) return doneFile();
      f.once('close', doneFile);
      try { f.end(); } catch (e) { doneFile(); }
    };
    const fail = (error, extra) => finish(Object.assign({ ok: false, error }, extra || {}));
    const bump = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => fail('分段超时（' + Math.round(STALL_MS / 1000) + ' 秒没有新数据）'), STALL_MS);
    };
    try {
      if (append) {
        if (fs.existsSync(dest) && fs.statSync(dest).size !== initial) {
          return fail('续传文件大小不符', { corrupt: true });
        }
      } else {
        try { fs.rmSync(dest, { force: true }); } catch (e) {}
      }
    } catch (e) {}
    f = fs.createWriteStream(dest, append ? { flags: 'a' } : { flags: 'w' });
    f.on('error', (e) => fail(e.message));
    bump();
    const req = followGet(url, { Range: 'bytes=' + start + '-' + end }, 0, (res, rq) => {
      resRef = res; reqRef = rq;
      // 分段请求必须拿到 206；返回 200 说明这条线路忽略了 Range，不能当分段用
      if (res.statusCode !== 206) {
        res.resume();
        return fail(res.statusCode === 200 ? '线路不支持分段下载' : ('HTTP ' + res.statusCode), { noRange: res.statusCode === 200 });
      }
      const cr = String(res.headers['content-range'] || '');
      const m = cr.match(/bytes\s+(\d+)-(\d+)\//i);
      if (m && (parseInt(m[1], 10) !== start || parseInt(m[2], 10) !== end)) {
        res.resume();
        return fail('分段范围不匹配', { noRange: true });
      }
      bump();
      if (typeof onProgress === 'function') onProgress(initial);
      res.on('data', (c) => { if (settled) return; got += c.length; bump(); if (typeof onProgress === 'function') onProgress(initial + got); });
      res.on('aborted', () => fail('连接被中断'));
      res.on('error', () => fail('下载流中断'));
      res.on('close', () => { if (!res.complete) fail('连接被中断'); });
      res.pipe(f, { end: false });
      res.on('end', () => {
        if (!res.complete) return;
        if (got !== want) return fail('分段大小不符（' + got + '/' + want + '）');
        finish({ ok: true });
      });
    }, (m) => fail(m));
    if (req && req.on) req.on('error', () => { if (!settled) fail('网络连接失败'); });
  });
}

// 分 4 段并发拉取，分段支持断点续传；某条线路卡住时自动换下一条候选并保留已下载的字节
async function downloadParallel (urls, dest, onProgress, knownTotal, onPick) {
  const list = [];
  for (const u of (Array.isArray(urls) ? urls : [urls])) if (u && list.indexOf(u) < 0) list.push(u);
  if (!list.length) return { ok: false, error: '没有可用的下载地址', fallbackSingle: true };
  let total = Number(knownTotal || 0);
  if (!total) {
    for (const u of list.slice(0, 3)) {
      const head = await probeSpeed(u, 65536, 8000);
      if (head.ok && head.total) { total = head.total; break; }
    }
  }
  if (!total || total < 2 * 1024 * 1024) return { ok: false, error: '文件大小未知或无需分段', fallbackSingle: true };
  const threads = 4;
  const chunk = Math.ceil(total / threads);
  const states = [];
  for (let i = 0; i < threads; i++) {
    const start = i * chunk;
    const end = Math.min(total - 1, start + chunk - 1);
    if (start > end) break;
    states.push({ part: dest + '.part' + i, start, end, need: end - start + 1, got: 0, done: false });
  }
  const cleanParts = () => { for (const st of states) { try { fs.unlinkSync(st.part); } catch (e) {} } };
  const report = () => {
    if (typeof onProgress !== 'function') return;
    let sum = 0;
    for (const st of states) sum += st.got;
    onProgress(Math.min(total, sum), total);
  };
  const stats = list.map((url) => ({ url, zero: 0, coolUntil: 0, noRange: false }));
  const pref = 1;
  const orderFor = (partIndex) => {
    const first = partIndex % pref;
    const order = [first];
    if (pref > 1) order.push(1 - first);
    for (let k = pref; k < stats.length; k++) order.push(k);
    return order;
  };
  const pickStat = (order, attempts) => {
    const now = Date.now();
    for (let k = 0; k < order.length; k++) {
      const s = stats[order[(attempts + k) % order.length]];
      if (!s.noRange && s.coolUntil <= now) return s;
    }
    return null;
  };
  const runPart = async (st, partIndex) => {
    const order = orderFor(partIndex);
    const startedAt = Date.now();
    let attempts = 0;
    while (!st.done && attempts < 16 && Date.now() - startedAt < 15 * 60 * 1000) {
      const stat = pickStat(order, attempts);
      if (!stat) {
        if (!stats.some((s) => !s.noRange)) return false;
        // 所有线路都在冷却：等一会儿再试
        await new Promise((r) => setTimeout(r, 1200));
        continue;
      }
      attempts++;
      let have = st.got;
      try {
        if (have > 0) {
          const sz = fs.existsSync(st.part) ? fs.statSync(st.part).size : 0;
          if (sz !== have) { have = 0; st.got = 0; try { fs.rmSync(st.part, { force: true }); } catch (e) {} }
        }
      } catch (e) { have = 0; st.got = 0; }
      if (attempts === 1 && typeof onPick === 'function') onPick({ url: stat.url, kbps: 0 }, partIndex);
      const r = await rangeToFile(stat.url, st.start + have, st.end, st.part, (n) => {
        if (n > st.got) { st.got = Math.min(st.need, n); report(); }
      }, { append: have > 0, have });
      if (r.ok && r.got === st.need) {
        st.got = st.need; st.done = true; stat.zero = 0; report();
        return true;
      }
      if (r.noRange) { stat.noRange = true; continue; }
      if ((r.got || 0) <= have) {
        stat.zero++;
        if (stat.zero >= 2) stat.coolUntil = Date.now() + 20000;
      } else {
        stat.zero = 0;
        st.got = Math.min(st.need, r.got); report();
      }
    }
    return false;
  };
  const okAll = await Promise.all(states.map((st, i) => runPart(st, i)));
  if (okAll.some((x) => !x)) {
    cleanParts();
    return { ok: false, error: '分段下载多次重试仍未完成（镜像线路不稳定）', fallbackSingle: true };
  }
  // 拼接前核对每段字节数
  for (const st of states) {
    let sz = 0;
    try { sz = fs.statSync(st.part).size; } catch (e) {}
    if (sz !== st.need) {
      cleanParts();
      return { ok: false, error: '分段文件不完整', fallbackSingle: true };
    }
  }
  const out = fs.createWriteStream(dest);
  let outErr = null;
  out.on('error', (e) => { outErr = e; });
  try {
    for (const st of states) {
      await new Promise((res2, rej2) => {
        const rd = fs.createReadStream(st.part);
        rd.on('error', rej2);
        rd.on('end', res2);
        rd.pipe(out, { end: false });
      });
    }
    await new Promise((res3, rej3) => { out.on('error', rej3); out.end(res3); });
  } catch (e) {
    try { out.destroy(); } catch (e2) {}
    cleanParts();
    return { ok: false, error: (outErr && outErr.message) || e.message, fallbackSingle: true };
  }
  cleanParts();
  const size = fs.existsSync(dest) ? fs.statSync(dest).size : 0;
  if (size !== total) return { ok: false, error: '下载大小不一致（' + size + '/' + total + '）', fallbackSingle: true };
  if (typeof onProgress === 'function') onProgress(size, total);
  return { ok: true, size, total, used: list[0] };
}

// 镜像优先：测速挑最快，失败自动换下一个；大文件走多源分段池，小文件/不支持分段时退回单连接
async function downloadBest (candidates, dest, onProgress, onPick) {
  const list = [];
  for (const u of candidates) if (u && list.indexOf(u) < 0) list.push(u);
  const ranked = await rankCandidates(list);
  if (typeof onPick === 'function' && ranked.length) onPick(ranked[0], 0);
  const urls = ranked.map((x) => x.url);
  const totalHit = ranked.find((x) => x.total > 0);
  const par = await downloadParallel(urls, dest, onProgress, totalHit ? totalHit.total : 0);
  if (par.ok) return { ok: true, used: par.used || urls[0], speed: (ranked[0] && ranked[0].kbps) || 0 };
  let lastErr = par.error || '';
  const singles = urls.slice(0, 3);
  for (let i = 0; i < singles.length; i++) {
    if (typeof onPick === 'function') onPick({ url: singles[i], kbps: (ranked[i] && ranked[i].kbps) || 0 }, i);
    const dl = await downloadTo(singles[i], dest, onProgress);
    if (dl.ok) return { ok: true, used: singles[i], speed: (ranked[i] && ranked[i].kbps) || 0 };
    lastErr = dl.error;
  }
  return { ok: false, error: lastErr || '全部下载源都失败' };
}


function unzip (zip, outDir) {
  const z7 = findSevenZip();
  if (z7) return sevenExtract(z7, zip, outDir);
  return new Promise((resolve) => {
    execFile(POWERSHELL, ['-NoProfile', '-Command',
      `Expand-Archive -LiteralPath '${zip.replace(/'/g, "''")}' -DestinationPath '${outDir.replace(/'/g, "''")}' -Force`],
      { windowsHide: true }, (err, stdout, stderr) => {
        resolve(err ? { ok: false, error: String(stderr || err.message) } : { ok: true });
      });
  });
}

function findAppDir (root) {
  const candidates = [
    path.join(root, 'resources', 'app'),
    path.join(root, 'app'),
    root
  ];
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, 'package.json')) && fs.existsSync(path.join(c, 'main.js'))) return c;
  }
  return '';
}

async function applyUpdate () {
  if (updating) return { ok: false, error: '更新正在进行' };
  const r = await checkUpdate();
  if (!r.ok) return { ok: false, error: r.error };
  if (!r.hasUpdate) return { ok: false, error: '当前已是最新版本' };
  if (!r.url) return { ok: false, error: '清单里没有下载地址（url）' };

  updating = true;
  const stamp = String(Date.now());
  const work = path.join(os.tmpdir(), 'arca-update-' + stamp);
  try {
    fs.mkdirSync(work, { recursive: true });
    const zip = path.join(work, 'pkg.zip');
    if (win) win.webContents.send('update:status', { phase: 'download' });
    let dl;
    if (/^https?:\/\//i.test(r.url)) {
      const prefixes = (Array.isArray(r.mirrors) && r.mirrors.length) ? r.mirrors.slice() : DEFAULT_MIRRORS.slice();
      const candidates = [];
      for (const pre of prefixes) if (pre) candidates.push(String(pre) + r.url);
      candidates.push(r.url);
      dl = await downloadBest(candidates, zip, null, (pick, i) => {
        if (win) win.webContents.send('update:status', { phase: 'download', mirror: true, attempt: i, speed: pick.kbps });
      });
    } else {
      dl = await downloadTo(r.url, zip);
    }
    if (!dl.ok) throw new Error(dl.error);

    if (win) win.webContents.send('update:status', { phase: 'extract' });
    const outDir = path.join(work, 'out');
    fs.mkdirSync(outDir, { recursive: true });
    const ex = await unzip(zip, outDir);
    if (!ex.ok) throw new Error(ex.error);

    const srcApp = findAppDir(outDir);
    if (!srcApp) throw new Error('压缩包里找不到可用的应用目录（需含 package.json 与 main.js）');

    let pkg;
    try { pkg = JSON.parse(fs.readFileSync(path.join(srcApp, 'package.json'), 'utf8')); } catch (e) { throw new Error('新版本 package.json 损坏'); }
    if (String(pkg.version) !== r.latest) throw new Error(`包内版本 ${pkg.version} 与清单 ${r.latest} 不一致`);

    // 可选：包里带了 vendor 目录就一并更新（内置依赖）
    const srcVendor = path.join(path.dirname(srcApp), 'vendor');
    if (fs.existsSync(srcVendor)) {
      fs.mkdirSync(VENDOR_DIR, { recursive: true });
      copyDir(srcVendor, VENDOR_DIR);
    }

    if (win) win.webContents.send('update:status', { phase: 'apply' });
    const appDir = __dirname;
    const backup = appDir + '.old-' + stamp;
    stopVideo();
    fs.renameSync(appDir, backup);
    copyDir(srcApp, appDir);

    saveConfig();
    if (win) win.webContents.send('update:status', { phase: 'done', version: r.latest });
    try { fs.rmSync(work, { recursive: true, force: true }); } catch (e) {}
    setTimeout(() => { app.relaunch(); app.exit(0); }, 1200);
    return { ok: true, version: r.latest, backup };
  } catch (e) {
    updating = false;
    try { fs.rmSync(work, { recursive: true, force: true }); } catch (e2) {}
    return { ok: false, error: e.message };
  }
}

function copyDir (src, dst) {
  ofs.mkdirSync(dst, { recursive: true });
  for (const name of ofs.readdirSync(src)) {
    const s = path.join(src, name);
    const d = path.join(dst, name);
    try {
      const st = ofs.statSync(s);
      if (st.isDirectory()) copyDir(s, d);
      else ofs.copyFileSync(s, d);
    } catch (e) {
      throw new Error(name + ' → ' + d + '（' + (e.code || e.message) + '）');
    }
  }
}

/* ---------- 内置模块（Folia / Filee / OpenSpeedy / Pavise）的更新 ---------- */

function send (evt, payload) {
  if (win && !win.isDestroyed()) {
    try { win.webContents.send(evt, payload); } catch (e) { /* 窗口已关 */ }
  }
}

function findExeDir (root, exeName, depth = 0) {
  if (depth > 3) return '';
  let entries = [];
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch (e) { return ''; }
  for (const e of entries) {
    if (!e.isFile()) continue;
    if (e.name.toLowerCase() === exeName.toLowerCase()) return root;
  }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const hit = findExeDir(path.join(root, e.name), exeName, depth + 1);
    if (hit) return hit;
  }
  return '';
}

const modRemote = {};

function cleanVer (v) { return String(v || '').replace(/^[vV]/, '').trim(); }

function githubRepoSlug (url) {
  const s = String(url || '').trim();
  const m = s.match(/github\.com\/([^/\s]+)\/([^/\s#?]+)/i) || s.match(/^([\w.-]+)\/([\w.-]+)$/);
  if (!m) return '';
  return m[1] + '/' + String(m[2] || '').replace(/\.git$/i, '');
}

function githubSlugPart (s) {
  return String(s || 'tool').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'tool';
}

/* 后加的 GitHub 工具：没有内置 vendor 清单，直接用它自己的 GitHub Release 做更新 */
function extraUpdateInfo (key) {
  const x = (config.extra || []).find((v) => v && v.key === key);
  if (!x || x.type === 'web') return null;
  const exe = String((config.apps || {})[key] || '');
  const repoSlug = githubRepoSlug(x.repo);
  return {
    extra: true,
    key,
    name: x.name || x.en || key,
    en: x.en || x.name || key,
    exe,
    dir: exe ? path.dirname(exe) : '',
    version: String(x.version || ''),
    repo: repoSlug ? ('https://github.com/' + repoSlug) : String(x.repo || ''),
    repoSlug,
    addedAt: x.addedAt || ''
  };
}

async function resolveGithubLatest (repo) {
  const slug = githubRepoSlug(repo);
  if (!slug) return { ok: false, error: '没有关联 GitHub 仓库' };
  let version = '';
  let assets = [];
  let source = 'github';
  const r = await readFeed('https://api.github.com/repos/' + slug + '/releases/latest');
  if (r.ok && r.data) {
    const data = r.data;
    version = cleanVer(data.tag_name || data.name || '');
    assets = Array.isArray(data.assets) ? data.assets.slice() : [];
  } else {
    const h = await githubHtmlRelease(slug);
    if (!h.ok) return { ok: false, error: h.error || r.error || '无法读取 GitHub 发布信息' };
    version = cleanVer(h.version || '');
    assets = Array.isArray(h.assets) ? h.assets.slice() : [];
    source = 'html';
  }
  if (!version) return { ok: false, error: '发布里没有版本号' };
  assets.sort((a, b) => scoreAsset(b.name, b.size) - scoreAsset(a.name, a.size));
  const hit = assets.find((a) => scoreAsset(a.name, a.size) > 0) || null;
  return {
    ok: true,
    version,
    source,
    repo: slug,
    url: hit ? String(hit.browser_download_url || '') : '',
    assetName: hit ? String(hit.name || '') : '',
    size: hit ? Number(hit.size || 0) : 0
  };
}

async function checkExtraModuleUpdate (key, ex) {
  ex = ex || extraUpdateInfo(key);
  if (!ex) return { ok: false, error: '找不到这个模块' };
  const current = String(ex.version || '');
  if (!ex.repoSlug) return { ok: false, error: '这个模块是手动添加的，没有关联 GitHub 仓库，无法在线更新', current };
  if (!ex.exe || !fs.existsSync(ex.exe)) return { ok: false, error: '找不到这个模块的主程序，请先重新设置程序位置', current };
  const rel = await resolveGithubLatest(ex.repoSlug);
  if (!rel.ok) return { ok: false, error: rel.error, current };
  if (!rel.url) return { ok: false, error: '这个发布里没有 Windows 可用的 zip/exe 资产', current };
  modRemote[key] = {
    version: rel.version,
    url: rel.url,
    asset: 'auto',
    assetName: rel.assetName,
    size: rel.size,
    repo: rel.repo,
    source: rel.source
  };
  return {
    ok: true,
    current,
    latest: rel.version,
    hasUpdate: !current || cmpVersion(rel.version, current) > 0,
    notes: 'GitHub · ' + rel.repo,
    url: rel.url,
    asset: 'auto',
    source: rel.source,
    repo: 'https://github.com/' + rel.repo
  };
}

function pickAssetUrl (assets, want) {
  if (!Array.isArray(assets) || !assets.length) return '';
  let hit = null;
  if (want) {
    try {
      const re = new RegExp(String(want), 'i');
      hit = assets.find((a) => re.test(String((a && a.name) || '')));
    } catch (e) { hit = null; }
  }
  if (!hit) hit = assets.find((a) => /\.zip$/i.test(String((a && a.name) || '')));
  if (!hit) hit = assets.find((a) => /\.exe$/i.test(String((a && a.name) || '')));
  return hit ? String(hit.browser_download_url || '') : '';
}

async function checkModuleUpdate (key) {
  const info = bundledInfo(key);
  if (!info) {
    const ex = extraUpdateInfo(key);
    if (ex) return await checkExtraModuleUpdate(key, ex);
    const x = (config.extra || []).find((v) => v && v.key === key);
    if (x && x.type === 'web') return { ok: false, error: '网页模块不支持在线更新' };
    return { ok: false, error: '这个模块没有内置副本，无法在线更新（可用「指定路径」指向外部安装）' };
  }
  const r = await readFeed(info.feed);
  if (!r.ok) return { ok: false, error: r.error, current: info.version };
  const spec = r.data || {};
  let latest = String(spec.version || '');
  let url = String(spec.url || '');
  let asset = String(spec.asset || 'zip').toLowerCase();
  let source = 'manifest';
  if (spec.api) {
    const a = await readFeed(String(spec.api));
    let data = (a.ok && a.data) ? a.data : null;
    if (!data) {
      // GitHub API 限流 / 403 时改读发布页
      const h = await githubHtmlRelease(String(spec.repo || ''));
      if (h.ok) data = { tag_name: 'v' + h.version, assets: h.assets || [] };
    }
    if (data) {
      const tag = cleanVer(data.tag_name || data.name);
      const au = pickAssetUrl(data.assets, spec.assetMatch);
      if (tag) { latest = tag; source = 'github'; }
      if (au) url = au;
    }
  }
  if (!latest) return { ok: false, error: '清单里没有 version 字段', current: info.version };
  modRemote[key] = { version: latest, url, asset };
  return {
    ok: true,
    current: info.version,
    latest,
    hasUpdate: cmpVersion(latest, info.version) > 0,
    notes: String(spec.notes || ''),
    url,
    asset,
    source,
    repo: String(spec.repo || '')
  };
}

let modAutoTimer = null;
let modAutoBusy = false;

/* 自动检查已装工具（内置 + 后加的 GitHub 工具）：启动后 10 秒跑一次，之后每 6 小时一次；失败不打扰用户，只记进配置 */
async function autoCheckModules (reason) {
  if (modAutoBusy) return { ok: false, error: 'busy' };
  modAutoBusy = true;
  const out = {};
  let okCount = 0;
  const keys = CATALOG.map((s) => s.key);
  for (const x of (config.extra || [])) {
    if (x && x.key && x.type !== 'web' && githubRepoSlug(x.repo) && keys.indexOf(x.key) < 0) keys.push(x.key);
  }
  for (const key of keys) {
    const curInfo = bundledInfo(key) || extraUpdateInfo(key);
    if (!curInfo) { out[key] = { latest: '', hasUpdate: false, checkedAt: new Date().toISOString(), error: '' }; continue; }
    try {
      const r = await checkModuleUpdate(key);
      if (r && r.ok) {
        okCount++;
        // 检查期间可能刚好装/更新完，按“此刻”的已装版本再判一次，避免旧结果把可更新标又挂回去
        const nowInfo = bundledInfo(key) || extraUpdateInfo(key);
        const nowVer = nowInfo ? String(nowInfo.version || '') : '';
        const latest = String(r.latest || '');
        const stillNew = !!(r.hasUpdate && (!nowVer || cmpVersion(latest, nowVer) > 0));
        out[key] = { latest, hasUpdate: stillNew, checkedAt: new Date().toISOString(), error: '' };
      } else {
        out[key] = { latest: '', hasUpdate: false, checkedAt: new Date().toISOString(), error: String((r && r.error) || '检查失败') };
      }
    } catch (e) {
      out[key] = { latest: '', hasUpdate: false, checkedAt: new Date().toISOString(), error: e.message };
    }
  }
  config.modUpdates = out;
  config.update.modLastCheck = new Date().toISOString();
  try { saveConfig(); } catch (e) {}
  modAutoBusy = false;
  pushState();
  return { ok: true, checked: okCount, reason: reason || 'timer' };
}

function startModuleAutoCheck () {
  if (modAutoTimer) clearInterval(modAutoTimer);
  setTimeout(() => { autoCheckModules('boot').catch(() => {}); }, 10000);
  modAutoTimer = setInterval(() => { autoCheckModules('timer').catch(() => {}); }, 6 * 60 * 60 * 1000);
}

/* 解包可能套多层（tar.gz → tar、安装器 → app-64.7z），一直解到 probe 能认出目录为止 */
async function extractWith (z7, archivePath, workRoot, probe) {
  let cur = archivePath;
  let dir = workRoot;
  for (let round = 0; round < 3; round++) {
    fs.mkdirSync(dir, { recursive: true });
    const r = await sevenExtract(z7, cur, dir);
    if (!r.ok) return { ok: false, error: r.error };
    const hit = probe(dir);
    if (hit) return { ok: true, dir: hit };
    const nested = findNestedArchive(dir);
    if (!nested) return { ok: false, error: '包内没有找到目标文件（可能换了打包形态）' };
    cur = nested;
    dir = path.join(workRoot, 'layer' + (round + 2));
    think('发现内层包 ' + path.basename(cur) + '，继续解一层');
  }
  const hit = probe(dir);
  return hit ? { ok: true, dir: hit } : { ok: false, error: '层数过多，解包失败' };
}

/* ---------------- 在线安装：推荐工具 / GitHub 自定义 ---------------- */

function fmtMB (n) {
  const mb = Number(n || 0) / 1048576;
  if (mb >= 1024) return (mb / 1024).toFixed(2) + ' GB';
  return (mb >= 100 ? mb.toFixed(0) : mb.toFixed(1)) + ' MB';
}

async function resolveRelease (spec) {
  const api = 'https://api.github.com/repos/' + spec.repo + '/releases/latest';
  const r = await readFeed(api);
  let apiError = r.error || '';
  if (r.ok && r.data) {
    const data = r.data;
    const version = cleanVer(data.tag_name || data.name || '');
    const assets = Array.isArray(data.assets) ? data.assets : [];
    let hit = null;
    try {
      const re = new RegExp(spec.assetRe, 'i');
      hit = assets.filter((a) => re.test(String((a && a.name) || '')))
        .sort((a, b) => (b.size || 0) - (a.size || 0))[0] || null;
    } catch (e) { hit = null; }
    if (!hit) hit = assets.filter((a) => /\.zip$/i.test(a.name)).sort((a, b) => (b.size || 0) - (a.size || 0))[0] || null;
    if (hit) {
      return { ok: true, version: version || '', name: hit.name, size: Number(hit.size || 0), url: String(hit.browser_download_url || '') };
    }
    apiError = '最新发布里没有匹配 ' + spec.assetRe + ' 的资产';
  }
  // GitHub API 不通/限流时改读发布页
  try {
    const h = await githubHtmlRelease(spec.repo);
    if (h.ok) {
      const assets = Array.isArray(h.assets) ? h.assets : [];
      let hit = null;
      try {
        const re = new RegExp(spec.assetRe, 'i');
        hit = assets.find((a) => re.test(String((a && a.name) || ''))) || null;
      } catch (e) { hit = null; }
      if (!hit) hit = assets.find((a) => /\.zip$/i.test(a.name)) || assets.find((a) => /\.exe$/i.test(a.name)) || null;
      if (hit) return { ok: true, version: h.version || '', name: hit.name, size: 0, url: String(hit.browser_download_url || ''), fallback: 'html' };
    }
  } catch (e) {}
  // 再退回随包的模块清单
  const local = path.join(MODULE_FEED_DIR, spec.slug + '.json');
  try {
    const d = JSON.parse(fs.readFileSync(local, 'utf8'));
    if (d && d.url) return { ok: true, version: cleanVer(d.version || ''), name: path.basename(String(d.url)), size: 0, url: String(d.url), fallback: true };
  } catch (e) {}
  return { ok: false, error: '读不到 GitHub 发布信息：' + (apiError || '未知错误') };
}

function findServerDir (root, depth) {
  depth = depth || 0;
  if (depth > 3) return '';
  let entries = [];
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch (e) { return ''; }
  const hasServer = entries.some((e) => e.isFile() && e.name.toLowerCase() === 'server.js');
  const hasNext = entries.some((e) => e.isDirectory() && e.name === '.next');
  if (hasServer && hasNext) return root;
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const hit = findServerDir(path.join(root, e.name), depth + 1);
    if (hit) return hit;
  }
  return '';
}

function hasVCRuntime () {
  return ['vcruntime140.dll', 'msvcp140.dll'].every((f) => fs.existsSync(path.join(SYS32, f)));
}

async function ensureNodeRuntime (onProgress) {
  const runtimeDir = path.join(VENDOR_TV, 'runtime');
  const nodeExe = path.join(runtimeDir, 'node.exe');
  if (fs.existsSync(nodeExe)) return { ok: true, path: nodeExe, note: '已存在' };
  think('部署 Node 运行时 ' + NODE_RUNTIME.version + '（LibreTV 依赖）', 'step');
  const dest = path.join(os.tmpdir(), 'arca-node-' + Date.now() + '.zip');
  const dl = await downloadBest(NODE_RUNTIME.urls, dest, onProgress || (() => {}));
  if (!dl.ok) return { ok: false, error: 'Node 运行时下载失败：' + dl.error };
  const work = path.join(os.tmpdir(), 'arca-node-x-' + Date.now());
  fs.mkdirSync(work, { recursive: true });
  const z7 = findSevenZip();
  if (!z7) return { ok: false, error: '缺少 7-Zip 解包工具' };
  const ex = await sevenExtract(z7, dest, work);
  if (!ex.ok) return { ok: false, error: '运行时解压失败：' + ex.error };
  const found = findExeDir(work, 'node.exe');
  if (!found) return { ok: false, error: '运行时包里没有 node.exe' };
  try { fs.rmSync(runtimeDir, { recursive: true, force: true }); } catch (e) {}
  try { copyDir(found, runtimeDir); } catch (e) { return { ok: false, error: '部署运行时失败：' + e.message }; }
  try { fs.rmSync(work, { recursive: true, force: true }); } catch (e) {}
  try { fs.rmSync(dest, { force: true }); } catch (e) {}
  return fs.existsSync(nodeExe) ? { ok: true, path: nodeExe } : { ok: false, error: '部署后找不到 node.exe' };
}

async function ensureVCRuntime () {
  if (hasVCRuntime()) return { ok: true, note: '已安装' };
  think('检测到缺少 VC++ 运行库，尝试自动部署', 'warn');
  const dest = path.join(os.tmpdir(), 'arca-vc-' + Date.now() + '.exe');
  const r = await downloadBest(VC_RUNTIME_URLS, dest, () => {});
  if (!r.ok) return { ok: false, error: 'VC++ 运行库下载失败：' + r.error };
  return new Promise((resolve) => {
    try {
      const ps = path.join(SYS32, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      execFile(ps, ['-NoProfile', '-Command', `Start-Process -FilePath '${dest.replace(/'/g, "''")}' -ArgumentList '/install','/quiet','/norestart' -Verb RunAs -Wait`], { windowsHide: true }, (err) => {
        try { fs.rmSync(dest, { force: true }); } catch (e) {}
        if (err) return resolve({ ok: false, error: '需要手动安装 VC++ 运行库' });
        think('VC++ 运行库部署完成', 'ok');
        resolve({ ok: hasVCRuntime(), error: hasVCRuntime() ? '' : '安装未完成' });
      });
    } catch (e) { resolve({ ok: false, error: e.message }); }
  });
}

function replaceDir (srcDir, targetDir) {
  const bak = targetDir + '.old-' + Date.now();
  if (fs.existsSync(targetDir)) fs.renameSync(targetDir, bak);
  try {
    copyDir(srcDir, targetDir);
  } catch (e) {
    try { fs.rmSync(targetDir, { recursive: true, force: true }); } catch (e2) {}
    try { if (fs.existsSync(bak)) fs.renameSync(bak, targetDir); } catch (e2) {}
    throw e;
  }
  try { if (fs.existsSync(bak)) fs.rmSync(bak, { recursive: true, force: true }); } catch (e) {}
}

function writeModuleMeta (dir, meta) {
  try {
    fs.writeFileSync(path.join(dir, 'arca-module.json'), JSON.stringify(meta, null, 2), 'utf8');
  } catch (e) {}
}

async function installModule (key) {
  const spec = CATALOG_BY_KEY[key];
  if (!spec) return { ok: false, error: '这个模块不支持在线安装' };
  if (installJobs[key] && installJobs[key].running) return { ok: false, error: '这个模块正在安装中' };
  const startedAt = Date.now();
  installJobs[key] = { running: true, phase: 'resolve', pct: 0, received: 0, total: 0, line: '解析发布信息', error: '', at: startedAt, key };
  const set = (patch) => { Object.assign(installJobs[key], patch); emitInstall(key); };
  const work = path.join(os.tmpdir(), 'arca-install-' + key + '-' + Date.now());
  try {
    fs.mkdirSync(work, { recursive: true });
    think('开始安装 ' + spec.en + '（来自 github.com/' + spec.repo + '）', 'step');
    const rel = await resolveRelease(spec);
    if (!rel.ok) throw new Error(rel.error);
    const b = VENDOR_BY_KEY[key];
    const wasRunning = spec.kind === 'server'
      ? !!(server || await portOpen(config.video.host, config.video.port))
      : await tasklistHas(spec.exe);
    set({ version: rel.version, total: rel.size, assetName: rel.name, line: '准备下载 ' + rel.name });
    think('[' + spec.en + '] 最新版 ' + (rel.version || '?') + ' · ' + rel.name + (rel.size ? ' · ' + fmtMB(rel.size) : ''));

    const dest = path.join(work, rel.name);
    const cands = mirrorCandidates(rel.url);
    const dl = await downloadBest(cands, dest, (got, total) => {
      const t = total || rel.size || 0;
      const pct = t ? Math.max(2, Math.min(99, Math.round((got / t) * 100))) : 4;
      set({ phase: 'download', received: got, total: t, pct, line: '下载中 ' + fmtMB(got) + (t ? ' / ' + fmtMB(t) : '') });
    }, (pick, i) => {
      think('[' + spec.en + '] 候选 ' + (i + 1) + ' · ' + String(pick.url).split('/')[2] + ' · ' + pick.kbps + ' KB/s', 'probe');
      if (i === 0) set({ mirror: String(pick.url).split('/')[2] });
    });
    if (!dl.ok) throw new Error('下载失败：' + dl.error);
    const gotSize = fs.statSync(dest).size;
    if (rel.size && Math.abs(gotSize - rel.size) > 1024 * 1024) throw new Error('下载大小不符（' + gotSize + ' vs ' + rel.size + '）');
    think('[' + spec.en + '] 下载完成 ' + fmtMB(gotSize) + ' · 用时 ' + ((Date.now() - startedAt) / 1000).toFixed(0) + ' 秒', 'ok');

    set({ phase: 'extract', pct: 99, line: '解包中' });
    const z7 = findSevenZip();
    if (!z7) throw new Error('缺少 7-Zip 解包工具（resources\\app\\tools\\7z.exe）');
    const probe = (root) => (spec.kind === 'server' ? findServerDir(root) : findExeDir(root, spec.exe));
    const ex = await extractWith(z7, dest, path.join(work, 'out'), probe);
    if (!ex.ok) throw new Error('解包失败：' + ex.error);
    const srcDir = ex.dir;
    think('[' + spec.en + '] 已解包：' + srcDir.replace(work, '…'));

    let finalDir = '';
    if (spec.kind === 'server') {
      finalDir = path.join(VENDOR_TV, 'app');
      set({ phase: 'env', line: '部署 Node 运行时' });
      const node = await ensureNodeRuntime((got, total) => {
        set({ phase: 'env', pct: total ? Math.min(97, Math.round((got / total) * 100)) : 50, line: 'Node 运行时 ' + fmtMB(got) + (total ? ' / ' + fmtMB(total) : '') });
      });
      if (!node.ok) throw new Error(node.error);
      if (server) { try { stopVideo(); } catch (e) {} await new Promise((r) => setTimeout(r, 500)); }
      replaceDir(srcDir, finalDir);
      writeModuleMeta(finalDir, { name: 'LibreTV', exe: 'server.js', version: rel.version, source: 'github.com/' + spec.repo, repo: 'https://github.com/' + spec.repo, installedAt: new Date().toISOString() });
      config.video.dir = VENDOR_TV;
      config.video.node = node.path;
      config.video.script = path.join(finalDir, 'server.js');
      config.video.cwd = finalDir;
      think('[' + spec.en + '] Node 运行时就位：' + node.path, 'ok');
    } else {
      finalDir = b.dir;
      set({ phase: 'env', line: '检查运行环境' });
      if (key === 'speed' || key === 'tune') {
        const vc = await ensureVCRuntime();
        if (!vc.ok) think('[' + spec.en + '] ' + vc.error + '，程序可能无法启动', 'warn');
      }
      // 程序正在运行的话先关掉，否则内置目录被占用无法替换
      if (await tasklistHas(b.exe)) {
        think('[' + spec.en + '] 检测到程序正在运行，先关闭再替换', 'step');
        stopApp(key);
        for (let i = 0; i < 24; i++) {
          await new Promise((r) => setTimeout(r, 250));
          if (!(await tasklistHas(b.exe))) break;
        }
        if (await tasklistHas(b.exe)) throw new Error(spec.en + ' 正在运行且无法自动关闭，请先退出它再更新');
      }
      replaceDir(srcDir, finalDir);
      writeModuleMeta(finalDir, { name: spec.en, exe: spec.exe, version: rel.version, source: 'github.com/' + spec.repo, repo: 'https://github.com/' + spec.repo, installedAt: new Date().toISOString() });
      config.apps[key] = path.join(finalDir, spec.exe);
      config.appUseBundled[key] = true;
    }
    saveConfig();
    try { fs.rmSync(work, { recursive: true, force: true }); } catch (e) {}
    set({ phase: 'done', pct: 100, line: '安装完成', running: false, error: '' });
    think('[' + spec.en + '] 安装完成 v' + (rel.version || '') + ' · ' + fmtMB(gotSize), 'ok');
    markModuleCurrent(key, rel.version);
    if (wasRunning) {
      if (spec.kind === 'server') setTimeout(() => { try { startVideo(); } catch (e) {} }, 900);
      else setTimeout(() => { try { launchApp(key, false); } catch (e) {} }, 900);
    }
    pushState();
    setTimeout(() => { if (installJobs[key]) delete installJobs[key]; }, 4000);
    return { ok: true, version: rel.version, dir: finalDir };
  } catch (e) {
    try { fs.rmSync(work, { recursive: true, force: true }); } catch (e2) {}
    set({ phase: 'error', running: false, error: e.message, line: '安装失败：' + e.message });
    think('[' + spec.en + '] 安装失败：' + e.message, 'err');
    installJobs[key].running = false;
    setTimeout(() => { if (installJobs[key] && !installJobs[key].running) delete installJobs[key]; }, 6000);
    return { ok: false, error: e.message };
  }
}

function uninstallModule (key) {
  const spec = CATALOG_BY_KEY[key];
  if (!spec) return { ok: false, error: '只能卸载推荐工具' };
  const b = VENDOR_BY_KEY[key];
  try {
    if (spec.kind === 'server') {
      if (config.video.detached !== true) {
        try { fs.rmSync(path.join(VENDOR_TV, 'app'), { recursive: true, force: true }); } catch (e) {}
      }
      config.video.dir = ''; config.video.script = ''; config.video.node = '';
    } else if (b) {
      try { fs.rmSync(b.dir, { recursive: true, force: true }); } catch (e) {}
      config.apps[key] = '';
    }
    config.modUpdates[key] = null;
    saveConfig();
    think('已卸载 ' + spec.en, 'warn');
    pushState();
    return { ok: true };
  } catch (e) { return { ok: false, error: e.message }; }
}

function scoreAsset (name, size) {
  const n = String(name || '').toLowerCase();
  let s = 0;
  if (!/\.(zip|exe|7z)$/.test(n)) return -999;
  if (/arm64|aarch64|arm|mips/.test(n)) s -= 120;
  if (/mac|darwin|osx|linux|android|\.dmg|\.deb|\.rpm|\.appimage/.test(n)) s -= 220;
  if (/win|windows|x64|amd64|x86_64/.test(n)) s += 45;
  if (/portable|standalone/.test(n)) s += 18;
  if (/mini|lite|slim/.test(n)) s += 10;
  if (/setup|installer/.test(n)) s += 30;
  if (/\bfull\b/.test(n)) s += 24;
  if (/\.zip$/.test(n)) s += 14;
  if (/sha256|checksums|\.txt|\.sig/.test(n)) s -= 300;
  // 命令行/托盘小工具不是能当主程序用的 GUI，别让它们抢过完整安装包
  if (/command|commandline|command-line|\bcli\b|console|\bcmd\b|daemon|watchdog/.test(n)) s -= 120;
  if (/utility|screensaver|cefsharp|player[_-]?cef/.test(n)) s -= 35;
  const mb = Number(size || 0) / 1048576;
  if (mb > 100) s -= 20;
  else if (mb > 60) s -= 8;
  s += Math.min(10, Math.log10(Number(size || 1)));
  return s;
}

function pickExeInDir (dir, depth) {
  depth = depth || 0;
  if (depth > 2) return '';
  let best = '', bestSize = 0;
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return ''; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) continue;
    if (!/\.exe$/i.test(e.name)) continue;
    if (/uninstall|uninst|unins|update|setup|crash|helper|vc_redist|elevate|watchdog/i.test(e.name)) continue;
    const sz = fs.statSync(p).size;
    if (sz > bestSize) { best = p; bestSize = sz; }
  }
  if (best) return best;
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const hit = pickExeInDir(path.join(dir, e.name), depth + 1);
    if (hit) return hit;
  }
  return '';
}

/* 部分 GitHub 工具是 .NET 桌面程序，装完还缺对应运行时；这里只认 .NET Desktop 的大版本 */
const DOTNET_DESKTOP_URLS = {
  '9': [
    'https://aka.ms/dotnet/9.0/windowsdesktop-runtime-win-x64.exe',
    'https://dotnetcli.azureedge.net/dotnet/WindowsDesktop/9.0.8/windowsdesktop-runtime-9.0.8-win-x64.exe'
  ]
};

function hasDotNetDesktop (major) {
  const root = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'dotnet', 'shared', 'Microsoft.WindowsDesktop.App');
  try {
    return fs.readdirSync(root).some((n) => String(n).split('.')[0] === String(major));
  } catch (e) { return false; }
}

function detectDotNetDesktop (dir, depth) {
  depth = depth || 0;
  if (depth > 3) return 0;
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return 0; }
  for (const e of entries) {
    if (!e.isFile() || !/\.runtimeconfig\.json$/i.test(e.name)) continue;
    try {
      const j = JSON.parse(fs.readFileSync(path.join(dir, e.name), 'utf8'));
      const fw = (j.runtimeOptions && Array.isArray(j.runtimeOptions.frameworks)) ? j.runtimeOptions.frameworks : [];
      for (const f of fw) {
        if (f && f.name === 'Microsoft.WindowsDesktop.App' && f.version) {
          const major = parseInt(String(f.version).split('.')[0], 10);
          if (major >= 8) return major;
        }
      }
    } catch (err) {}
  }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const hit = detectDotNetDesktop(path.join(dir, e.name), depth + 1);
    if (hit) return hit;
  }
  return 0;
}

async function ensureDotNetDesktop (major) {
  if (hasDotNetDesktop(major)) return { ok: true, note: '已安装' };
  const urls = DOTNET_DESKTOP_URLS[String(major)];
  if (!urls) return { ok: false, error: '没有 .NET ' + major + ' 的自动安装源' };
  think('检测到需要 .NET ' + major + ' 桌面运行时，自动部署', 'warn');
  const dest = path.join(os.tmpdir(), 'arca-dotnet-' + major + '-' + Date.now() + '.exe');
  const r = await downloadBest(urls.slice(), dest, () => {});
  if (!r.ok) return { ok: false, error: '.NET 运行时下载失败：' + r.error };
  return new Promise((resolve) => {
    try {
      const ps = path.join(SYS32, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      execFile(ps, ['-NoProfile', '-Command', `Start-Process -FilePath '${dest.replace(/'/g, "''")}' -ArgumentList '/install','/quiet','/norestart' -Verb RunAs -Wait`], { windowsHide: true, timeout: 6 * 60 * 1000 }, (err) => {
        try { fs.rmSync(dest, { force: true }); } catch (e) {}
        if (err) return resolve({ ok: false, error: '需要手动确认安装 .NET ' + major + ' 桌面运行时' });
        const ok = hasDotNetDesktop(major);
        think(ok ? '.NET ' + major + ' 运行时就位' : '.NET ' + major + ' 安装未完成', ok ? 'ok' : 'warn');
        resolve({ ok, error: ok ? '' : '安装未完成' });
      });
    } catch (e) { resolve({ ok: false, error: e.message }); }
  });
}

/* GitHub API 未登录时很容易 403（限流）；发布页本身不限额，用它兜底列资产 */
function fetchText (url, timeout) {
  return new Promise((resolve) => {
    if (!url) return resolve({ ok: false, error: '空地址' });
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; resolve(v); } };
    const visit = (u, depth) => {
      if (depth > 5) return done({ ok: false, error: '重定向太多' });
      let lib;
      try { lib = new URL(u).protocol === 'https:' ? https : http; } catch (e) { return done({ ok: false, error: '地址不合法' }); }
      const req = lib.get(u, { timeout: timeout || 15000, headers: { 'User-Agent': 'Mozilla/5.0 ARCA/1.3.6', 'Accept': 'text/html,application/xhtml+xml' } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          const next = new URL(res.headers.location, u).toString();
          return visit(next, depth + 1);
        }
        if (res.statusCode !== 200) { res.resume(); return done({ ok: false, status: res.statusCode, error: '发布页返回 ' + res.statusCode }); }
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { body += c; });
        res.on('end', () => done({ ok: true, text: body, finalUrl: u }));
      });
      req.on('error', (e) => done({ ok: false, error: e.message }));
      req.on('timeout', () => { try { req.destroy(); } catch (e) {} done({ ok: false, error: '连接发布页超时' }); });
    };
    visit(url, 0);
  });
}

function decodeHtml (s) {
  return String(s || '')
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}

async function githubHtmlRelease (repo) {
  const latest = await fetchText('https://github.com/' + repo + '/releases/latest');
  if (!latest.ok) return { ok: false, error: latest.error || '读不到发布页' };
  const m = /\/releases\/tag\/([^/?#]+)/.exec(String(latest.finalUrl || ''));
  if (!m) {
    // /releases/latest 被重定向回 /releases，说明这个仓库根本没发过 Release
    return { ok: false, error: '这个仓库没有发布包，不能直接装；换一个推荐工具试试' };
  }
  const tag = decodeURIComponent(m[1]);
  const fragUrl = 'https://github.com/' + repo + '/releases/expanded_assets/' + tag.split('/').map(encodeURIComponent).join('/');
  const frag = await fetchText(fragUrl);
  if (!frag.ok) return { ok: false, error: frag.error || '读不到发布资产' };
  const assets = [];
  const seen = new Set();
  const re = /href="([^"]*\/releases\/download\/[^"]+)"/g;
  let hit;
  while ((hit = re.exec(frag.text))) {
    let href = decodeHtml(hit[1]);
    if (/^https?:\/\//i.test(href)) href = new URL(href).pathname;
    if (!href.startsWith('/')) continue;
    const name = decodeURIComponent(href.split('/').pop() || '');
    if (!name || seen.has(name)) continue;
    if (!/\.(zip|exe|7z)$/i.test(name)) continue;
    seen.add(name);
    assets.push({ name, size: 0, browser_download_url: 'https://github.com' + href });
  }
  if (!assets.length) return { ok: false, error: '这个仓库的发布页里没有 zip/exe/7z 资产' };
  return { ok: true, version: cleanVer(tag), assets };
}

async function installFromGithub (input) {
  const raw = String(input || '').trim();
  if (!raw) return { ok: false, error: '请填写 GitHub 仓库地址或发布资产直链' };
  let repo = '';
  let assetUrl = '';
  let assetName = '';
  const dl = raw.match(/^https?:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/releases\/download\/[^/\s]+\/([^?#\s]+)/i);
  if (dl) {
    repo = dl[1] + '/' + dl[2];
    assetUrl = raw.split('?')[0];
    assetName = decodeURIComponent(dl[3]);
  } else {
    const m = raw.match(/github\.com\/([^/\s]+)\/([^/\s#?]+)/i) || raw.match(/^([\w.-]+)\/([\w.-]+)$/);
    if (!m) return { ok: false, error: '无法识别仓库，请填 owner/repo 或 github.com/owner/repo' };
    repo = m[1] + '/' + m[2].replace(/\.git$/i, '');
  }
  repo = repo.replace(/\.git$/i, '');
  const earlyName = repo.split('/')[1] || 'tool';
  const slug = String(earlyName).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'tool';
  const key = 'gh-' + slug;
  const job = { key, en: earlyName, phase: 'resolve', pct: 0, line: '解析发布包…', running: true };
  const setJob = (patch) => {
    Object.assign(job, patch || {});
    installJobs[key] = Object.assign({}, job);
    emitInstall(key);
  };
  try {
    fs.mkdirSync(VENDOR_DIR, { recursive: true });
    setJob({});
    let version = '', size = 0, url = assetUrl;
    if (!url) {
      think('解析 ' + repo + ' 的最新发布', 'step');
      let assets = [];
      const r = await readFeed('https://api.github.com/repos/' + repo + '/releases/latest');
      if (r.ok && r.data) {
        const data = r.data;
        version = cleanVer(data.tag_name || data.name || '');
        assets = (Array.isArray(data.assets) ? data.assets : []).slice();
      } else {
        // API 限流 403 / 网络不通时改读发布页；没有 Release 的仓库会在这里得到明确提示
        think('GitHub 接口不可用（' + (r.error || '未知') + '），改读发布页', 'warn');
        const h = await githubHtmlRelease(repo);
        if (!h.ok) {
          setJob({ running: false, phase: 'error', error: h.error });
          return { ok: false, error: h.error };
        }
        version = h.version;
        assets = h.assets.slice();
        think('发布页兜底：' + repo + ' ' + (version || ''), 'step');
      }
      assets.sort((a, b) => scoreAsset(b.name, b.size) - scoreAsset(a.name, a.size));
      const hit = assets.find((a) => scoreAsset(a.name, a.size) > 0);
      if (!hit) { setJob({ running: false, phase: 'error', error: '没有 Windows 资产' }); return { ok: false, error: '这个发布里没有 Windows 可用的 zip/exe 资产' }; }
      url = String(hit.browser_download_url || '');
      assetName = hit.name;
      size = Number(hit.size || 0);
      think('选中资产 ' + assetName + ' · ' + fmtMB(size));
      setJob({ phase: 'download', line: '下载 ' + assetName + ' · ' + fmtMB(size) });
    } else {
      think('使用指定资产 ' + assetName, 'step');
    }
    if (!url) { setJob({ running: false, phase: 'error', error: '没有下载地址' }); return { ok: false, error: '拿不到下载地址' }; }

    const work = path.join(os.tmpdir(), 'arca-gh-' + Date.now());
    fs.mkdirSync(work, { recursive: true });
    const dest = path.join(work, assetName || 'download.bin');
    const cands = mirrorCandidates(url);
    const onProg = (done, total) => {
      const pct = total ? Math.max(1, Math.min(99, Math.round(done * 100 / total))) : 0;
      if (pct && pct !== job.pct) setJob({ phase: 'download', pct, line: '下载 ' + fmtMB(done) + ' / ' + fmtMB(total) });
    };
    const res = await downloadBest(cands, dest, onProg, (pick) => think('候选 ' + String(pick.url).split('/')[2] + ' · ' + pick.kbps + ' KB/s', 'probe'));
    if (!res.ok) { setJob({ running: false, phase: 'error', error: res.error }); return { ok: false, error: '下载失败：' + res.error }; }
    setJob({ phase: 'extract', pct: 99, line: '解包…' });
    const z7 = findSevenZip();
    if (!z7) { setJob({ running: false, phase: 'error', error: '缺少 7-Zip' }); return { ok: false, error: '缺少 7-Zip' }; }
    const target = path.join(VENDOR_DIR, 'custom-' + slug);
    let exePath = '';
    let exeDir = '';
    const isSetup = /\.exe$/i.test(assetName) && /(setup|installer|install[-_. ])/i.test(assetName);
    if (isSetup) {
      // Inno/NSIS 这类安装器 7-Zip 解不开，只能静默装到 vendor；Lively 就是这种
      setJob({ phase: 'install', line: '运行安装器…（大包可能要几分钟）' });
      try { fs.rmSync(target, { recursive: true, force: true }); } catch (e) {}
      fs.mkdirSync(target, { recursive: true });
      const ins = await runInstaller(dest, target);
      if (!ins.ok) throw new Error('安装器执行失败：' + ins.error);
      exePath = pickExeInDir(target);
      if (!exePath) throw new Error('安装完成，但目录里找不到主程序');
      exeDir = path.dirname(exePath);
    } else {
      // 探针返回“主程序所在目录”，extractWith 才能继续嵌套解包
      const probe = (root) => { const p = pickExeInDir(root); return p ? path.dirname(p) : ''; };
      const ex = await extractWith(z7, dest, path.join(work, 'out'), probe);
      if (ex.ok) {
        const found = pickExeInDir(ex.dir);
        if (!found) throw new Error('包里找不到可执行文件（可能是安装器或非 Windows 包）');
        const rel = path.relative(ex.dir, found);
        replaceDir(ex.dir, target);
        exePath = path.join(target, rel);
        exeDir = path.dirname(exePath);
      } else if (/\.exe$/i.test(assetName)) {
        // 单文件绿色版：直接放进 vendor
        try { fs.rmSync(target, { recursive: true, force: true }); } catch (e) {}
        fs.mkdirSync(target, { recursive: true });
        const single = path.join(target, assetName);
        fs.copyFileSync(dest, single);
        exePath = single;
        exeDir = target;
      } else {
        throw new Error('解包失败：' + ex.error);
      }
    }
    // .NET 桌面工具缺运行时会直接闪退，装完顺便把对应大版本运行库补上
    const needDotNet = detectDotNetDesktop(target);
    if (needDotNet && !hasDotNetDesktop(needDotNet)) {
      setJob({ phase: 'env', line: '部署 .NET ' + needDotNet + ' 桌面运行时…' });
      const dn = await ensureDotNetDesktop(needDotNet);
      if (!dn.ok) think('[' + earlyName + '] ' + dn.error + '，程序可能无法启动', 'warn');
    }
    const exeName = path.basename(exePath);
    const name = earlyName;
    config.extra = (config.extra || []).filter((x) => x.key !== key);
    config.extra.unshift({
      key, name, en: name, type: 'app', desc: 'GitHub 工具 · ' + repo,
      repo: 'https://github.com/' + repo, version: version || '', license: '',
      addedAt: new Date().toISOString()
    });
    config.apps[key] = exePath;
    saveConfig();
    think('已添加 GitHub 工具 ' + name + '（' + exeName + '）', 'ok');
    setJob({ running: false, phase: 'done', pct: 100, line: '已装入 ' + name });
    pushState();
    return { ok: true, key, name, exe: config.apps[key], version };
  } catch (e) {
    think('从 GitHub 添加失败：' + e.message, 'err');
    setJob({ running: false, phase: 'error', error: e.message });
    return { ok: false, error: e.message };
  }
}

/* ---------------- 推荐：每日 GitHub 高星 ---------------- */

const PICKS_PATH = path.join(USER_DIR, 'picks.json');
const PICK_QUERIES = [
  'topic:windows stars:>3000',
  'topic:portable stars:>2000',
  'windows tool in:name,description stars:>3000',
  'windows desktop app in:name,description stars:>3000',
  'topic:windows-app stars:>1200',
  'windows utility in:name,description stars:>2500',
  'windows manager in:name,description stars:>2000',
  'windows editor in:name,description stars:>2000'
];
const PICK_BAD = /awesome|tutorial|cheat|roadmap|interview|course|dotfiles|template|boilerplate|list of|collection of|handbook|guide|example|sample|curated|exploit|vulnerab|mimikatz|malware|ransomware|backdoor|trojan|keylogger|steal|phish|ddos|crack|keygen|activator|pirat|injector|cheat engine|circumvention|bypass|version manager|driver|firmware|emulator|porting|kernel|rootkit|\brom\b|ps5|ps4|nintendo|librar|framework|header-only|polyfill|\bsdk\b|for android|android|\bios\b|\bcli\b|command-line|plugin for|plugin that|dataset|docker|releases$/i;
const PICK_WIN = /windows|win32|win64|\.exe|portable|desktop/i;
const PICK_FALLBACK = [
  { repo: 'microsoft/PowerToys', name: 'PowerToys', stars: 118000, lang: 'C#', desc: '微软官方 Windows 增强套件：窗口分区、批量重命名、拾色器、键盘映射等一整套小工具。', updated: '2026-11-20' },
  { repo: 'localsend/localsend', name: 'LocalSend', stars: 66000, lang: 'Dart', desc: '跨设备局域网互传文件，手机和电脑都不用装服务器，扫码即连。', updated: '2026-11-18' },
  { repo: 'ventoy/Ventoy', name: 'Ventoy', stars: 65000, lang: 'C', desc: 'U 盘装上它之后，把 ISO 直接拷进去就能开机选镜像，不用反复格式化。', updated: '2026-11-16' },
  { repo: 'marktext/marktext', name: 'MarkText', stars: 50000, lang: 'JavaScript', desc: '简洁的 Markdown 编辑器，实时预览、支持数学公式与图表，便携包解压即用。', updated: '2026-11-12' },
  { repo: 'hmrserver/Umi-OCR', name: 'Umi-OCR', stars: 39000, lang: 'Python', desc: '离线截图/批量 OCR，中文识别率高，支持 PDF 与二维码，完全本地运行。', updated: '2026-11-19' },
  { repo: 'files-community/Files', name: 'Files', stars: 37000, lang: 'C#', desc: 'Windows 资源管理器的现代替代品，多标签、双栏、云盘挂载都有。', updated: '2026-11-21' },
  { repo: 'pbatard/rufus', name: 'Rufus', stars: 33000, lang: 'C', desc: '制作启动 U 盘的老牌工具，速度稳定，ISO 校验与分区方案都能调。', updated: '2026-11-17' },
  { repo: 'mifi/lossless-cut', name: 'LosslessCut', stars: 33000, lang: 'JavaScript', desc: '不重新编码的无损视频剪切，几秒切出片段，适合快速裁广告、拆素材。', updated: '2026-11-15' },
  { repo: 'ShareX/ShareX', name: 'ShareX', stars: 32000, lang: 'C#', desc: '截图、录屏、上传一体化，快捷键与工作流可自定义，便携版直接跑。', updated: '2026-11-14' },
  { repo: 'QL-Win/QuickLook', name: 'QuickLook', stars: 32000, lang: 'C#', desc: '按空格键快速预览文件，像 macOS 的 Quick Look，支持 Office 与压缩包。', updated: '2026-11-13' },
  { repo: 'agalwood/Motrix', name: 'Motrix', stars: 47000, lang: 'JavaScript', desc: '全功能下载管理器，HTTP/BT/磁力都吃，界面干净，支持多线程与限速。', updated: '2026-11-11' },
  { repo: 'FreeTubeApp/FreeTube', name: 'FreeTube', stars: 18000, lang: 'JavaScript', desc: '注重隐私的 YouTube 客户端，无广告无追踪，支持订阅与本地收藏。', updated: '2026-11-10' }
];

function pickDayKey () {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}

function pickQuery (page) {
  const dayNum = Math.floor(Date.now() / 86400000);
  return PICK_QUERIES[(dayNum + page) % PICK_QUERIES.length];
}

function readPicksCache () {
  try { return JSON.parse(fs.readFileSync(PICKS_PATH, 'utf8')); } catch (e) { return null; }
}

function normalizePick (it) {
  return {
    repo: String(it.full_name || ''),
    name: String(it.name || (it.full_name || '').split('/')[1] || ''),
    desc: String(it.description || '暂无简介'),
    stars: Number(it.stargazers_count || 0),
    lang: String(it.language || ''),
    updated: String(it.pushed_at || '').slice(0, 10),
    url: String(it.html_url || ('https://github.com/' + it.full_name))
  };
}

async function fetchPicks (page) {
  const qs = [pickQuery(page), pickQuery(page + 4)];
  const seen = new Set();
  const pool = [];
  let okQuery = '';
  for (const q of qs) {
    const url = 'https://api.github.com/search/repositories?q=' + encodeURIComponent(q) + '&sort=stars&order=desc&per_page=30';
    const r = await readFeed(url);
    if (!r.ok || !r.data || !Array.isArray(r.data.items)) {
      if (!pool.length) return { ok: false, error: r.error || '搜索接口不可用', query: q };
      continue;
    }
    okQuery = okQuery || q;
    for (const it of r.data.items) {
      if (!it || !it.full_name || it.archived || it.disabled || it.fork) continue;
      const text = String(it.name || '') + ' ' + String(it.description || '');
      if (!PICK_WIN.test(text)) continue;
      if (PICK_BAD.test(text)) continue;
      if (seen.has(it.full_name)) continue;
      const norm = normalizePick(it);
      if (norm.stars < 1200) continue;
      seen.add(it.full_name);
      pool.push(norm);
    }
  }
  pool.sort((a, b) => b.stars - a.stars);
  const items = pool.slice(0, 12);
  if (!items.length) return { ok: false, error: '这次没筛出合适的仓库', query: okQuery };
  return { ok: true, items, query: okQuery };
}

function rotateList (list, n) {
  if (!list.length) return list;
  const k = ((n % list.length) + list.length) % list.length;
  return list.slice(k).concat(list.slice(0, k));
}

async function getPicks (opts) {
  const page = Math.max(0, Number(opts && opts.page) || 0);
  const force = !!(opts && opts.force);
  const day = pickDayKey();
  const cache = readPicksCache();
  if (!force && cache && cache.day === day && Number(cache.page) === page && Array.isArray(cache.items) && cache.items.length) {
    return Object.assign({ cached: true }, cache);
  }
  think('刷新今日推荐 · ' + pickQuery(page), 'probe');
  const r = await fetchPicks(page);
  if (r.ok) {
    const data = { day, page, items: r.items, source: 'github', query: r.query, at: new Date().toISOString() };
    try { fs.writeFileSync(PICKS_PATH, JSON.stringify(data, null, 2)); } catch (e) {}
    think('推荐就绪：' + r.items.length + ' 个仓库，按星数排序', 'ok');
    return data;
  }
  think('推荐接口没通（' + r.error + '），改用离线清单', 'warn');
  if (cache && Array.isArray(cache.items) && cache.items.length) {
    return Object.assign({}, cache, { stale: true, error: r.error });
  }
  return { day, page, items: rotateList(PICK_FALLBACK, page * 4).slice(0, 12), source: 'offline', at: new Date().toISOString(), error: r.error };
}

/* 搜 GitHub：关键词直接查仓库，星数排序，命中 Windows 的排前面 */
async function searchGithub (kw) {
  const q = String(kw || '').trim();
  if (!q) return { ok: false, error: '请输入关键词' };
  const full = q + ' in:name,description stars:>200';
  const url = 'https://api.github.com/search/repositories?q=' + encodeURIComponent(full) + '&sort=stars&order=desc&per_page=30';
  think('搜索 GitHub：' + q, 'probe');
  const r = await readFeed(url);
  if (!r.ok || !r.data || !Array.isArray(r.data.items)) {
    const friendly = /403|rate/i.test(String(r.error)) ? 'GitHub 搜索被限流了，等一分钟再搜' : ('搜索失败：' + (r.error || ''));
    return { ok: false, error: friendly };
  }
  const items = r.data.items
    .filter((it) => it && it.full_name && !it.archived && !it.disabled)
    .filter((it) => !PICK_BAD.test(String(it.name || '') + ' ' + String(it.description || '')))
    .map(normalizePick);
  items.sort((a, b) => {
    const wa = PICK_WIN.test(a.name + ' ' + a.desc) ? 0 : 1;
    const wb = PICK_WIN.test(b.name + ' ' + b.desc) ? 0 : 1;
    return wa - wb || b.stars - a.stars;
  });
  const out = items.slice(0, 20);
  think('搜索到 ' + out.length + ' 个可选仓库', out.length ? 'ok' : 'warn');
  return { ok: true, items: out, total: Number(r.data.total_count || 0), query: q };
}

/* ---------------- 推荐翻译：优先 AI 接口，没有就用免费翻译 ---------------- */

const TRANS_PATH = path.join(USER_DIR, 'trans.json');
function loadTrans () {
  try { return JSON.parse(fs.readFileSync(TRANS_PATH, 'utf8')) || {}; } catch (e) { return {}; }
}
function saveTrans (obj) {
  try { fs.writeFileSync(TRANS_PATH, JSON.stringify(obj, null, 2)); } catch (e) {}
}
function targetLang () {
  return effectiveLang();
}
function effectiveLang () {
  if (config.lang) return config.lang;
  const loc = String(app.getLocale() || 'zh-CN');
  return /^zh/i.test(loc) ? 'zh-CN' : loc;
}
function hasChinese (s) {
  return /[\u4e00-\u9fa5]/.test(String(s || ''));
}
async function aiTranslateTexts (texts, target) {
  const cfg = config.think || {};
  if (!cfg.apiKey) return null;
  const base = String(cfg.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const r = await postJson(base + '/chat/completions', { Authorization: 'Bearer ' + cfg.apiKey }, {
    model: cfg.model || 'gpt-4o-mini',
    temperature: 0,
    messages: [
      { role: 'system', content: 'You translate software descriptions into ' + target + '. Keep product names and technical terms untouched. Return ONLY a JSON array of strings, same length and order as the input.' },
      { role: 'user', content: JSON.stringify(texts) }
    ]
  }, 60000);
  if (!r.ok || !r.data) return null;
  try {
    const content = String((r.data.choices && r.data.choices[0] && r.data.choices[0].message && r.data.choices[0].message.content) || '');
    const s = content.indexOf('[');
    const e = content.lastIndexOf(']');
    if (s < 0 || e <= s) return null;
    const arr = JSON.parse(content.slice(s, e + 1));
    if (!Array.isArray(arr) || arr.length !== texts.length) return null;
    return arr.map((x) => String(x));
  } catch (err) { return null; }
}
async function freeTranslateText (text, target) {
  const url = 'https://api.mymemory.translated.net/get?q=' + encodeURIComponent(String(text).slice(0, 420)) + '&langpair=' + encodeURIComponent('en|' + target);
  const r = await readFeed(url);
  if (!r.ok || !r.data || !r.data.responseData) return '';
  const t = String(r.data.responseData.translatedText || '');
  if (!t || /MYMEMORY WARNING|QUERY LENGTH LIMIT/i.test(t)) return '';
  return t;
}
async function translatePicks (items) {
  const target = targetLang();
  if (/^zh/i.test(target)) {
    const list = (items || []).filter((it) => it && it.desc && !hasChinese(it.desc));
    if (!list.length) return { ok: true, map: {} };
    const cache = loadTrans();
    const pending = [];
    const map = {};
    for (const it of list) {
      const key = target + '|' + it.repo + '|' + it.desc;
      if (cache[key]) map[it.repo] = cache[key];
      else pending.push({ it, key });
    }
    if (pending.length) {
      think('翻译 ' + pending.length + ' 条推荐简介 → ' + target, 'step');
      const ai = await aiTranslateTexts(pending.map((x) => x.it.desc), target);
      if (ai) {
        pending.forEach((x, i) => {
          if (ai[i]) { map[x.it.repo] = ai[i]; cache[x.key] = ai[i]; }
        });
        think('AI 翻译完成', 'ok');
      } else {
        let got = 0;
        let cursor = 0;
        const workers = Math.min(4, pending.length);
        const one = (x) => Promise.race([
          freeTranslateText(x.it.desc, target).catch(() => ''),
          new Promise((res) => setTimeout(() => res(''), 9000))
        ]);
        const worker = async () => {
          while (true) {
            const i = cursor++;
            if (i >= pending.length) return;
            const t = await one(pending[i]);
            if (t) { map[pending[i].it.repo] = t; cache[pending[i].key] = t; got++; }
          }
        };
        await Promise.all(Array.from({ length: workers }, worker));
        think('免费翻译完成 ' + got + '/' + pending.length, got ? 'ok' : 'warn');
      }
      saveTrans(cache);
    }
    return { ok: true, map, target, source: config.think.apiKey ? 'ai' : 'mymemory' };
  }
  return { ok: false, error: '本机语言不是中文，暂不需要翻译' };
}

function runInstaller (exePath, destDir) {
  return new Promise((resolve) => {
    let done = false;
    let timer = null;
    let p = null;
    const finish = (r) => { if (done) return; done = true; if (timer) clearTimeout(timer); resolve(r); };
    try {
      p = spawn(exePath, ['/S', '/SILENT', '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/NOICONS', '--silent', '/D=' + destDir, '/DIR=' + destDir], { cwd: path.dirname(exePath), windowsHide: true, stdio: 'ignore' });
    } catch (e) { return resolve({ ok: false, error: '无法运行安装包：' + e.message }); }
    timer = setTimeout(() => {
      try { p.kill(); } catch (e) {}
      finish({ ok: false, error: '安装包执行超时，请改用「导入更新包」手动更新' });
    }, 6 * 60 * 1000);
    p.on('exit', (code) => finish(code === 0 ? { ok: true } : { ok: false, error: '安装包退出码 ' + code }));
    p.on('error', (e) => finish({ ok: false, error: '无法运行安装包：' + e.message }));
  });
}

function sleep (ms) { return new Promise((r) => setTimeout(r, ms)); }

function killByName (exeName) {
  return new Promise((resolve) => {
    try { execFile(TASKKILL, ['/IM', exeName, '/T', '/F'], { windowsHide: true }, () => resolve()); } catch (e) { resolve(); }
  });
}

function dirSignature (dir) {
  try {
    let size = 0;
    let files = 0;
    for (const e of ofs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      try {
        const st = ofs.statSync(p);
        size += st.size;
        files += 1;
      } catch (err) {}
    }
    return files + ':' + size;
  } catch (e) { return '0:0'; }
}

/* 安装器退出不等于文件写完：等到程序目录齐了、大小连续两次不变，才算装好 */
async function waitInstallComplete (root, exeName, timeoutMs) {
  const limit = Date.now() + (timeoutMs || 90000);
  let last = '';
  let stable = 0;
  while (Date.now() < limit) {
    const dir = findExeDir(root, exeName);
    if (dir) {
      let files = 0;
      try { files = fs.readdirSync(dir).filter((f) => fs.statSync(path.join(dir, f)).isFile()).length; } catch (e) {}
      const sig = dirSignature(dir);
      if (files >= 8) {
        if (sig && sig === last) stable++;
        else stable = 0;
        if (stable >= 2) return dir;
      }
      last = sig;
    }
    await sleep(1200);
  }
  return findExeDir(root, exeName);
}

function installerPayloadOk (dir, info) {
  try {
    if (!fs.existsSync(dir)) return false;
    const exeName = info && info.exe ? path.basename(String(info.exe)) : '';
    if (exeName && !fs.existsSync(path.join(dir, exeName))) return false;
    // 只有当前内置副本本身就是 Electron 程序时，才要求那几个运行文件
    const electron = info && info.dir && fs.existsSync(path.join(info.dir, 'resources.pak'));
    if (electron) {
      const must = ['resources.pak', 'snapshot_blob.bin', 'v8_context_snapshot.bin'];
      if (!must.every((f) => fs.existsSync(path.join(dir, f)))) return false;
    }
    return fs.readdirSync(dir).filter((f) => fs.statSync(path.join(dir, f)).isFile()).length >= 8;
  } catch (e) { return false; }
}

function findSevenZip () {
  const cands = [
    path.join(__dirname, 'tools', '7z.exe'),
    path.join(VENDOR_DIR, 'filee', 'engines', '7zip', '7z.exe'),
    path.join(VENDOR_DIR, 'filee', 'engines', '7zip', '7za.exe')
  ];
  for (const c of cands) { if (fs.existsSync(c)) return c; }
  return '';
}

function sevenExtract (z7, file, outDir) {
  return new Promise((resolve) => {
    execFile(z7, ['x', '-y', '-bd', '-o' + outDir, file], { windowsHide: true, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve(err ? { ok: false, error: String(stderr || err.message).slice(0, 300) } : { ok: true });
    });
  });
}

function findNestedArchive (dir, depth = 0) {
  if (depth > 2) return '';
  let best = '', bestSize = 0;
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return ''; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      const hit = findNestedArchive(p, depth + 1);
      if (hit) { const sz = fs.statSync(hit).size; if (sz > bestSize) { best = hit; bestSize = sz; } }
    } else if (/\.(7z|zip|tar|tgz)$/i.test(e.name)) {
      const sz = fs.statSync(p).size;
      if (sz > bestSize) { best = p; bestSize = sz; }
    }
  }
  return best;
}

// 安装器可能自己建桌面/开始菜单快捷方式，跑完把它们清掉，别污染用户桌面
async function cleanModuleShortcuts (info, work, since) {
  const dirs = [
    path.join(process.env.USERPROFILE || '', 'Desktop'),
    path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs'),
    path.join(process.env.PUBLIC || 'C:\\Users\\Public', 'Desktop')
  ].filter(Boolean);
  const cutoff = since || (Date.now() - 15 * 60 * 1000);
  const names = [
    info && info.name, info && info.slug,
    info && info.exe ? path.basename(String(info.exe), path.extname(String(info.exe))) : ''
  ].filter(Boolean).map((s) => String(s).toLowerCase());
  for (const d of dirs) {
    let files = [];
    try { files = fs.readdirSync(d); } catch (e) { continue; }
    for (const f of files) {
      if (!/\.lnk$/i.test(f)) continue;
      const lower = f.replace(/\.lnk$/i, '').toLowerCase();
      if (!names.some((n) => n === lower || lower.startsWith(n))) continue;
      const p = path.join(d, f);
      let st = null;
      try { st = fs.statSync(p); } catch (e) { continue; }
      if (st.mtimeMs < cutoff) continue;
      try { fs.rmSync(p, { force: true }); } catch (e) {}
    }
  }
}


/* 后加的 GitHub 工具：复用它们自己的 GitHub Release 做在线更新 / 本地更新包导入 */
async function applyExtraModuleUpdate (key, zipPath) {
  if (updating) return { ok: false, error: '已有更新正在进行' };
  const ex = extraUpdateInfo(key);
  if (!ex) return { ok: false, error: '找不到这个模块' };
  if (!ex.exe || !fs.existsSync(ex.exe)) return { ok: false, error: '找不到这个模块的主程序，请先重新设置程序位置' };
  if (!zipPath && !ex.repoSlug) return { ok: false, error: '这个模块是手动添加的，没有关联 GitHub 仓库，无法在线更新' };

  let version = String(ex.version || '');
  let assetName = '';
  let downloadUrl = '';
  let expectSize = 0;
  if (zipPath) {
    assetName = path.basename(String(zipPath));
    try {
      const fr = await checkModuleUpdate(key);
      if (fr && fr.ok && fr.latest && (!version || cmpVersion(String(fr.latest), version) > 0)) version = String(fr.latest);
    } catch (e) {}
  } else {
    let fresh = null;
    try { fresh = await checkModuleUpdate(key); } catch (e) { fresh = null; }
    if (!fresh || !fresh.ok) return { ok: false, error: (fresh && fresh.error) || '检查更新失败' };
    if (!fresh.hasUpdate) return { ok: false, error: '当前已是最新版本 ' + (fresh.current || version || '') };
    const remote = modRemote[key] || {};
    downloadUrl = String(remote.url || fresh.url || '');
    expectSize = Number(remote.size || 0);
    version = String(remote.version || fresh.latest || version);
    assetName = String(remote.assetName || '');
    if (!assetName && downloadUrl) {
      try { assetName = decodeURIComponent(String(downloadUrl).split('/').pop().split('?')[0]); } catch (e) { assetName = 'download.bin'; }
    }
    if (!downloadUrl) return { ok: false, error: '发布里没有可用的 Windows 下载包' };
    if (!path.extname(assetName)) assetName += '.zip';
  }

  const stamp = String(Date.now());
  const work = path.join(os.tmpdir(), 'arca-mod-' + githubSlugPart(key) + '-' + stamp);
  const safeName = String(assetName || 'pkg.bin').replace(/[\\/:*?"<>|]/g, '_');
  const relDir = path.dirname(ex.exe);
  const vendorRoot = path.resolve(VENDOR_DIR);
  const curDir = path.resolve(relDir);
  const inVendor = curDir === vendorRoot || curDir.startsWith(vendorRoot + path.sep);
  const fallbackSlug = githubSlugPart(ex.repoSlug ? ex.repoSlug.split('/')[1] : key.replace(/^gh-/, ''));
  const target = inVendor ? curDir : path.join(VENDOR_DIR, 'custom-' + fallbackSlug);
  const wasRunning = await tasklistHas(ex.exe);
  updating = true;
  let backup = '';
  let movedOld = false;
  try {
    fs.mkdirSync(work, { recursive: true });
    const file = path.join(work, safeName);
    send('module:updateStatus', { key, phase: 'download' });
    if (zipPath) {
      fs.copyFileSync(String(zipPath), file);
    } else {
      const candidates = mirrorCandidates(downloadUrl);
      const dl = await downloadBest(candidates, file,
        (received, total) => send('module:updateStatus', { key, phase: 'download', received, total, mirror: true }),
        (pick, i) => send('module:updateStatus', { key, phase: 'download', retry: i, received: 0, total: 0, mirror: true, source: pick.url, speed: pick.kbps })
      );
      if (!dl.ok) throw new Error('下载失败（镜像与直连都没成功）：' + dl.error);
      if (expectSize && Math.abs(fs.statSync(file).size - expectSize) > 2 * 1024 * 1024) {
        throw new Error('下载大小不符（' + fs.statSync(file).size + ' vs ' + expectSize + '）');
      }
    }
    const z7 = findSevenZip();
    if (!z7) throw new Error('缺少 7-Zip 解包工具（resources\\app\\tools\\7z.exe）');

    if (wasRunning) {
      send('module:updateStatus', { key, phase: 'apply' });
      stopApp(key);
      for (let i = 0; i < 24; i++) {
        await sleep(250);
        if (!(await tasklistHas(ex.exe))) break;
      }
      if (await tasklistHas(ex.exe)) throw new Error(ex.name + ' 正在运行且无法自动关闭，请先退出它再更新');
    }

    let srcDir = '';
    let relExe = '';
    let installerDone = false;
    if (/\.exe$/i.test(safeName)) {
      const looksSetup = /(setup|installer|install[-_. ])/i.test(safeName);
      if (!looksSetup) {
        // 单文件绿色版：把新的 exe 放成一个目录再整体替换
        const singleDir = path.join(work, 'single');
        fs.mkdirSync(singleDir, { recursive: true });
        const singleName = path.basename(ex.exe) || safeName;
        fs.copyFileSync(file, path.join(singleDir, singleName));
        srcDir = singleDir;
        relExe = singleName;
      } else {
        // 先尝试用 7-Zip 直接解包安装器，避免运行安装器写注册表/塞快捷方式
        send('module:updateStatus', { key, phase: 'extract' });
        const outDir = path.join(work, 'out');
        fs.mkdirSync(outDir, { recursive: true });
        const probe = (root) => { const p = pickExeInDir(root); return p ? path.dirname(p) : ''; };
        try {
          const exOut = await extractWith(z7, file, outDir, probe);
          if (exOut.ok) {
            const found = pickExeInDir(exOut.dir);
            if (found) {
              srcDir = exOut.dir;
              relExe = path.relative(exOut.dir, found);
            }
          }
        } catch (e) {}
        if (!srcDir) {
          // 兜底：静默运行安装器，先备份旧目录，失败时回滚
          send('module:updateStatus', { key, phase: 'install' });
          const bak = target + '.old-' + stamp;
          if (fs.existsSync(target)) {
            try { fs.renameSync(target, bak); } catch (e) { throw new Error('无法准备安装目录（程序可能仍在运行）：' + e.message); }
            movedOld = true;
            backup = bak;
          }
          fs.mkdirSync(target, { recursive: true });
          const ir = await runInstaller(file, target);
          if (!ir.ok) throw new Error('安装器执行失败：' + ir.error);
          await sleep(1200);
          let exeFound = pickExeInDir(target);
          const exeBase = path.basename(ex.exe);
          for (let i = 0; !exeFound && i < 12; i++) {
            await sleep(1000);
            const dir = findExeDir(target, exeBase);
            if (dir) exeFound = path.join(dir, exeBase);
          }
          if (!exeFound) throw new Error('安装器没有在目标目录产出可执行文件，已尝试回滚');
          relExe = path.relative(target, exeFound);
          srcDir = target;
          installerDone = true;
          movedOld = false;
        }
      }
    } else {
      send('module:updateStatus', { key, phase: 'extract' });
      const outDir = path.join(work, 'out');
      fs.mkdirSync(outDir, { recursive: true });
      const probe = (root) => { const p = pickExeInDir(root); return p ? path.dirname(p) : ''; };
      const exOut = await extractWith(z7, file, outDir, probe);
      if (!exOut.ok) throw new Error('解包失败：' + exOut.error);
      const found = pickExeInDir(exOut.dir);
      if (!found) throw new Error('包里找不到可执行文件（可能是安装器或非 Windows 包）');
      srcDir = exOut.dir;
      relExe = path.relative(exOut.dir, found);
    }
    if (!srcDir) throw new Error('更新包没有可用的程序文件');

    let finalExe = '';
    if (installerDone) {
      finalExe = path.join(target, relExe);
    } else {
      // 先在目标同盘准备新目录，替换前校验 exe，失败保留原目录
      const staged = target + '.new-' + stamp;
      try {
        fs.rmSync(staged, { recursive: true, force: true });
        copyDir(srcDir, staged);
      } catch (e) {
        try { fs.rmSync(staged, { recursive: true, force: true }); } catch (e2) {}
        throw new Error('准备新版本文件失败（当前版本未改动）：' + e.message);
      }
      const pickedExe = pickExeInDir(staged);
      if (!pickedExe) {
        try { fs.rmSync(staged, { recursive: true, force: true }); } catch (e) {}
        throw new Error('新版本目录里找不到可执行文件（已中止，当前版本未改动）');
      }
      relExe = path.relative(staged, pickedExe);
      const bak = target + '.old-' + stamp;
      if (fs.existsSync(target)) {
        try { fs.renameSync(target, bak); } catch (e) {
          try { fs.rmSync(staged, { recursive: true, force: true }); } catch (e2) {}
          throw new Error('无法替换程序目录（程序可能仍在运行）：' + e.message);
        }
        movedOld = true;
        backup = bak;
      }
      try {
        fs.renameSync(staged, target);
      } catch (e) {
        try { if (movedOld && fs.existsSync(bak)) fs.renameSync(bak, target); } catch (e2) {}
        movedOld = false;
        throw new Error('替换程序目录失败，已回滚：' + e.message);
      }
      movedOld = false;
      finalExe = path.join(target, relExe);
    }

    if (!fs.existsSync(finalExe)) {
      const alt = pickExeInDir(target);
      if (alt) finalExe = alt;
      else throw new Error('新版本里找不到主程序');
    }

    const needDotNet = detectDotNetDesktop(target);
    if (needDotNet && !hasDotNetDesktop(needDotNet)) {
      try {
        send('module:updateStatus', { key, phase: 'env' });
        await ensureDotNetDesktop(needDotNet);
      } catch (e) {}
    }

    if (!version) version = String(ex.version || '');
    const x = (config.extra || []).find((v) => v && v.key === key);
    if (x) x.version = version;
    config.apps[key] = finalExe;
    try { writeMetaVersion(target, ex.name, path.basename(finalExe), version); } catch (e) {}
    saveConfig();
    send('module:updateStatus', { key, phase: 'done', version });
    markModuleCurrent(key, version);
    pushState();
    setTimeout(() => { autoCheckModules('after-apply').catch(() => {}); }, 2500);
    if (wasRunning) setTimeout(() => { try { launchApp(key, false); } catch (e) {} }, 900);
    try { fs.rmSync(work, { recursive: true, force: true }); } catch (e) {}
    updating = false;
    return { ok: true, version, backup };
  } catch (e) {
    try {
      if (movedOld && backup) {
        try { fs.rmSync(target, { recursive: true, force: true }); } catch (e2) {}
        if (fs.existsSync(backup)) fs.renameSync(backup, target);
      }
    } catch (e2) {}
    updating = false;
    try { fs.rmSync(work, { recursive: true, force: true }); } catch (e2) {}
    return { ok: false, error: e.message };
  }
}

/* 三种发布形态：zip（含程序目录）、exe（单文件替换）、installer（NSIS 安装包静默装进内置目录） */
async function applyModuleUpdate (key, zipPath) {
  if (updating) return { ok: false, error: '已有更新正在进行' };
  const info = bundledInfo(key);
  if (!info) {
    const x = (config.extra || []).find((v) => v && v.key === key);
    if (x && x.type === 'web') return { ok: false, error: '网页模块不支持在线更新' };
    if (x) return await applyExtraModuleUpdate(key, zipPath);
    return { ok: false, error: '这个模块没有内置副本可更新' };
  }

  let spec = null;
  let kind = 'zip';
  if (!zipPath) {
    // 先问一次 GitHub 最新版（同时刷新 modRemote），避免拿随包清单里的旧版本误判“已是最新”
    let fresh = null;
    try { fresh = await checkModuleUpdate(key); } catch (e) { fresh = null; }
    if (fresh && fresh.ok && !fresh.hasUpdate) {
      return { ok: false, error: '当前已是最新版本 ' + info.version };
    }
    const r = await readFeed(info.feed);
    if (!r.ok && !(fresh && fresh.ok)) return { ok: false, error: r.error };
    spec = (r.ok && r.data) ? Object.assign({}, r.data) : {};
    const remote = modRemote[key];
    if (remote && remote.url) {
      spec = Object.assign({}, spec, { url: remote.url, version: remote.version, asset: remote.asset });
    } else if (fresh && fresh.ok && fresh.url) {
      spec = Object.assign({}, spec, { url: fresh.url, version: fresh.latest, asset: fresh.asset });
    }
    if (!spec.url) return { ok: false, error: '清单里没有下载地址（url）' };
    kind = String(spec.asset || 'zip').toLowerCase();
    if (spec.version && cmpVersion(String(spec.version), info.version) <= 0) {
      return { ok: false, error: '当前已是最新版本 ' + info.version };
    }
  } else {
    const base = path.basename(String(zipPath)).toLowerCase();
    const mainExe = VENDOR_BY_KEY[key] ? VENDOR_BY_KEY[key].exe.toLowerCase() : 'server.js';
    if (base === mainExe) kind = 'exe';
    else if (/\.exe$/i.test(base)) kind = 'installer';
    else kind = 'zip';
    // 导入本地包时也读一次清单，只为拿到目标版本号写进 meta
    try {
      const lr = await readFeed(info.feed);
      if (lr.ok && lr.data) spec = lr.data;
    } catch (e) {}
    if (kind === 'installer') {
      // 本地安装包没有随包清单，用 GitHub 最新版本号兜底，避免把版本号写回旧值
      try {
        const fr = await checkModuleUpdate(key);
        if (fr && fr.ok && fr.latest && cmpVersion(String(fr.latest), String((spec && spec.version) || '')) > 0) {
          spec = Object.assign({}, spec, { version: fr.latest });
        }
      } catch (e) {}
    }
  }
  // tar.gz / 7z 等其他压缩格式统一按压缩包走 7-Zip 解包
  if (kind !== 'exe' && kind !== 'installer') kind = 'zip';
  if (!VENDOR_BY_KEY[key] && kind !== 'zip') kind = 'zip';

  const stamp = String(Date.now());
  const updateStart = Date.now();
  const work = path.join(os.tmpdir(), 'arca-mod-' + info.slug + '-' + stamp);
  const b = VENDOR_BY_KEY[key] || null;
  const mainExeName = b ? b.exe : 'server.js';
  const isServer = !b;
  const wasRunning = isServer
    ? !!(server || await portOpen(config.video.host, config.video.port))
    : await tasklistHas(info.exe);
  updating = true;
  try {
    fs.mkdirSync(work, { recursive: true });
    const file = path.join(work, kind === 'zip' ? 'pkg.zip' : 'pkg.exe');
    send('module:updateStatus', { key, phase: 'download' });
    if (zipPath) {
      fs.copyFileSync(zipPath, file);
    } else {
      const prefixes = [];
      for (const pre of DEFAULT_MIRRORS.concat(Array.isArray(spec.mirrorPrefixes) ? spec.mirrorPrefixes : [])) {
        if (pre && prefixes.indexOf(pre) < 0) prefixes.push(pre);
      }
      const candidates = [];
      for (const pre of prefixes) if (pre) candidates.push(String(pre) + spec.url);
      candidates.push(spec.url);
      const best = await downloadBest(candidates, file,
        (received, total) => send('module:updateStatus', { key, phase: 'download', received, total, mirror: true }),
        (pick, i) => send('module:updateStatus', { key, phase: 'download', retry: i, received: 0, total: 0, mirror: true, source: pick.url, speed: pick.kbps })
      );
      if (!best.ok) throw new Error('下载失败（镜像与直连都没成功）：' + best.error);
      spec.__usedMirror = true;
    }
    let newVersion = spec ? String(spec.version || '') : '';

    if (kind === 'exe') {
      const target = path.join(info.dir, b.exe);
      if (!fs.existsSync(target)) throw new Error('内置目录里找不到 ' + b.exe);
      send('module:updateStatus', { key, phase: 'apply' });
      if (wasRunning) stopApp(key);
      await new Promise((r) => setTimeout(r, 700));
      const backup = target + '.old-' + stamp;
      try { fs.renameSync(target, backup); } catch (e) { throw new Error('旧版本文件被占用：' + e.message); }
      fs.copyFileSync(file, target);
      if (!newVersion) newVersion = info.version;
      writeMetaVersion(info.dir, info.name, b.exe, newVersion);
      send('module:updateStatus', { key, phase: 'done', version: newVersion });
      markModuleCurrent(key, newVersion);
      pushState();
      setTimeout(() => { autoCheckModules('after-apply').catch(() => {}); }, 2500);
      if (wasRunning) setTimeout(() => { try { launchApp(key, false); } catch (e) {} }, 900);
      try { fs.rmSync(work, { recursive: true, force: true }); } catch (e) {}
      updating = false;
      return { ok: true, version: newVersion, backup };
    }

    send('module:updateStatus', { key, phase: 'extract' });
    const outDir = path.join(work, 'out');
    fs.mkdirSync(outDir, { recursive: true });
    let searchRoot = outDir;
    if (kind === 'zip') {
      const z7 = findSevenZip();
      if (z7) {
        // 支持 tar.gz 套 tar 等多层包（LibreTV standalone 就是 tar.gz）
        const probe = (root) => (isServer ? findServerDir(root) : findExeDir(root, b.exe));
        const ex = await extractWith(z7, file, outDir, probe);
        if (!ex.ok) throw new Error('解包失败：' + ex.error);
        searchRoot = ex.dir;
      } else {
        const ex = await unzip(file, outDir);
        if (!ex.ok) throw new Error(ex.error);
      }
    } else {
      // 先用 7-Zip 直接解开安装包：不运行安装器，就不会弹窗、写注册表、往桌面塞快捷方式
      const z7 = findSevenZip();
      let unpacked = '';
      if (z7) {
        const ex = await sevenExtract(z7, file, outDir);
        if (ex.ok) {
          unpacked = findExeDir(outDir, b.exe);
          if (!unpacked) {
            const nested = findNestedArchive(outDir);
            if (nested) {
              const sub = path.join(work, 'nested');
              fs.mkdirSync(sub, { recursive: true });
              const ex2 = await sevenExtract(z7, nested, sub);
              if (ex2.ok) { unpacked = findExeDir(sub, b.exe); if (unpacked) searchRoot = sub; }
            }
          }
        }
      }
      if (!unpacked) {
        // 兜底：静默把安装包装进临时目录
        const instDir = path.join(work, 'inst');
        fs.mkdirSync(instDir, { recursive: true });
        send('module:updateStatus', { key, phase: 'install' });
        const ir = await runInstaller(file, instDir);
        if (!ir.ok) throw new Error(ir.error);
        let got = await waitInstallComplete(instDir, b.exe, 90000);
        if (!got || !installerPayloadOk(got, info)) {
          // 有的安装包会忽略 /D，装到用户默认目录；再去那儿捞一次
        const guesses = [
          path.join(process.env.LOCALAPPDATA || '', 'Programs'),
          path.join(process.env.LOCALAPPDATA || '', String(info.name || '')),
          path.join(process.env.LOCALAPPDATA || '', String(info.slug || '')),
          path.join(process.env.APPDATA || ''),
          path.join(process.env.APPDATA || '', String(info.name || '')),
          path.join(process.env.ProgramFiles || ''),
          path.join(process.env.ProgramFiles || '', String(info.name || '')),
          path.join(process.env.LOCALAPPDATA || '', 'Programs', String(info.name || ''))
        ].filter((g) => g && g.length > 3);
          for (const g of guesses) {
            if (!fs.existsSync(g)) continue;
            const hit = await waitInstallComplete(g, b.exe, 20000);
            if (hit && installerPayloadOk(hit, info)) { got = hit; break; }
          }
        }
        if (!got) throw new Error('安装包没有产出完整程序目录（可能被 /D 参数忽略），请改用「导入更新包」');
        await killByName(b.exe);
        await sleep(1200);
        try { copyDir(got, outDir); } catch (e) { throw new Error('搬运安装产物失败[' + got + ']：' + e.message); }
        try { fs.rmSync(instDir, { recursive: true, force: true }); } catch (e) {}
      }
      await cleanModuleShortcuts(info, work, updateStart);
    }

    const srcDir = isServer ? findServerDir(searchRoot) : findExeDir(searchRoot, b.exe);
    if (!srcDir) throw new Error(`更新内容里找不到 ${mainExeName}，这个发布包的形态与内置副本不一致`);
    if (kind === 'installer' && !installerPayloadOk(srcDir, info)) {
      throw new Error('安装包产出的文件不完整，已中止，内置副本未改动');
    }

    const metaSrc = path.join(srcDir, 'arca-module.json');
    if (fs.existsSync(metaSrc)) {
      try {
        const meta = JSON.parse(fs.readFileSync(metaSrc, 'utf8'));
        if (newVersion && String(meta.version) !== newVersion) {
          throw new Error(`包内版本 ${meta.version} 与清单 ${newVersion} 不一致`);
        }
        if (!newVersion) newVersion = String(meta.version || '');
      } catch (e) {
        if (e.message.includes('不一致')) throw e;
      }
    } else if (newVersion) {
      fs.writeFileSync(metaSrc, JSON.stringify({ name: info.name, exe: mainExeName, version: newVersion }, null, 2), 'utf8');
    }

    send('module:updateStatus', { key, phase: 'apply' });
    await new Promise((r) => setTimeout(r, 300));
    if (wasRunning) {
      if (isServer) { try { stopVideo(); } catch (e) {} }
      else {
        stopApp(key);
        // 等进程真正退出，避免目录仍被占用导致改名失败
        for (let i = 0; i < 20; i++) {
          await new Promise((r) => setTimeout(r, 250));
          if (!(await tasklistHas(info.exe))) break;
        }
      }
    }
    await new Promise((r) => setTimeout(r, isServer ? 700 : 200));

    const backup = info.dir + '.old-' + stamp;
    const staged = info.dir + '.new-' + stamp;
    try {
      if (fs.existsSync(staged)) fs.rmSync(staged, { recursive: true, force: true });
      copyDir(srcDir, staged);
    } catch (e) {
      try { fs.rmSync(staged, { recursive: true, force: true }); } catch (e2) {}
      throw new Error('准备新版本文件失败（内置副本未改动）：' + e.message);
    }
    if (!fs.existsSync(path.join(staged, mainExeName))) {
      try { fs.rmSync(staged, { recursive: true, force: true }); } catch (e) {}
      throw new Error('新版本文件里缺主程序（内置副本未改动）');
    }
    try {
      fs.renameSync(info.dir, backup);
    } catch (e) {
      try { fs.rmSync(staged, { recursive: true, force: true }); } catch (e2) {}
      throw new Error('无法替换内置目录（程序可能仍在运行）：' + e.message);
    }
    try {
      fs.renameSync(staged, info.dir);
    } catch (e) {
      try { fs.renameSync(backup, info.dir); } catch (e2) {}
      throw new Error('替换内置目录失败，已回滚：' + e.message);
    }

    if (!newVersion) newVersion = info.version;
    writeMetaVersion(info.dir, info.name, mainExeName, newVersion);
    send('module:updateStatus', { key, phase: 'done', version: newVersion });
    markModuleCurrent(key, newVersion);
    pushState();
    setTimeout(() => { autoCheckModules('after-apply').catch(() => {}); }, 2500);

    if (wasRunning) {
      if (isServer) setTimeout(() => { try { startVideo(); } catch (e) {} }, 900);
      else setTimeout(() => { try { launchApp(key, false); } catch (e) {} }, 900);
    }
    try { fs.rmSync(work, { recursive: true, force: true }); } catch (e) {}
    updating = false;
    return { ok: true, version: newVersion, backup };
  } catch (e) {
    updating = false;
    try { fs.rmSync(work, { recursive: true, force: true }); } catch (e2) {}
    return { ok: false, error: e.message };
  }
}

function writeMetaVersion (dir, name, exe, version) {
  try {
    const p = path.join(dir, 'arca-module.json');
    let meta = {};
    if (fs.existsSync(p)) { try { meta = JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) {} }
    meta.name = meta.name || name;
    meta.exe = meta.exe || exe;
    meta.version = version;
    fs.writeFileSync(p, JSON.stringify(meta, null, 2), 'utf8');
  } catch (e) {}
}

/* ---------- 窗口 ---------- */

let splash = null;
let splashShownAt = 0;
const SPLASH_MIN_MS = 2150;

function createSplash () {
  try {
    splash = new BrowserWindow({
      width: 480,
      height: 320,
      frame: false,
      transparent: true,
      resizable: false,
      movable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      show: false,
      hasShadow: false,
      backgroundColor: '#00000000',
      title: 'ARCA',
      icon: ICON_PATH,
      webPreferences: { contextIsolation: true, nodeIntegration: false, spellcheck: false }
    });
    splash.loadFile(path.join(__dirname, 'renderer', 'splash.html'));
    splash.once('ready-to-show', () => {
      if (!splash) return;
      try { splash.showInactive(); } catch (e) {}
      splashShownAt = Date.now();
    });
    splash.on('closed', () => { splash = null; });
  } catch (e) {
    splash = null;
  }
}

function revealMain () {
  if (!win) return;
  const elapsed = splashShownAt ? Date.now() - splashShownAt : 0;
  const wait = Math.max(0, SPLASH_MIN_MS - elapsed);
  setTimeout(() => {
    if (splash && !splash.isDestroyed()) { try { splash.close(); } catch (e) {} }
    splash = null;
    if (win && !win.isDestroyed()) {
      win.show();
      try { win.focus(); } catch (e) {}
    }
    if (process.env.HEBI_SELFTEST === '1') runSelfTest();
  }, wait);
}

function createWindow () {
  win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 1040,
    minHeight: 680,
    show: false,
    frame: false,
    backgroundColor: '#ffffff',
    title: 'ARCA',
    icon: ICON_PATH,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
      spellcheck: false
    }
  });

  win.webContents.on('console-message', (e, level, message) => { console.log('[renderer] ' + message); });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => {
    revealMain();
  });
  win.on('maximize', () => pushState());
  win.on('unmaximize', () => pushState());
  win.on('closed', () => { win = null; });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^http/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

async function runSelfTest () {
  if (selftestDone) return;
  selftestDone = true;
  const out = process.env.HEBI_SELFTEST_OUT || path.join(APP_ROOT, 'selftest.png');
  const wait = parseInt(process.env.HEBI_SELFTEST_WAIT || '2500', 10);
  try {
    await new Promise((r) => setTimeout(r, 1200));
    if (process.env.HEBI_SELFTEST_JS) {
      await win.webContents.executeJavaScript(process.env.HEBI_SELFTEST_JS, true);
    }
    await new Promise((r) => setTimeout(r, wait));
    const img = await win.webContents.capturePage();
    fs.writeFileSync(out, img.toPNG());
    console.log('SELFTEST_OK ' + out);
  } catch (e) {
    console.log('SELFTEST_FAIL ' + e.message);
  }
  setTimeout(() => app.exit(0), 600);
}

/* ---------- IPC ---------- */

ipcMain.handle('state:get', () => buildState());

ipcMain.handle('modules:launch', (e, key) => {
  const m = moduleByKey(key);
  if (!m) return { ok: false, error: '模块不存在' };
  if (m.kind === 'server') return startVideo();
  if (m.kind === 'web') return { ok: true };
  return launchApp(key, false);
});

ipcMain.handle('modules:launchAdmin', (e, key) => launchApp(key, true));

ipcMain.handle('modules:focus', (e, key) => focusApp(key));

ipcMain.handle('modules:stop', (e, key) => {
  if (key === 'video') return stopVideo();
  const m = moduleByKey(key);
  if (m && m.kind === 'web') return { ok: true };
  return stopApp(key);
});

ipcMain.handle('modules:add', (e, payload) => addModule(payload));
ipcMain.handle('modules:remove', (e, key) => removeModule(key));
ipcMain.handle('modules:hide', (e, key) => hideCatalogModule(key));
ipcMain.handle('modules:restore', (e, key) => restoreCatalogModule(key || ''));
ipcMain.handle('modules:about', (e, key) => enrichModuleAbout(key));
ipcMain.handle('modules:install', (e, key) => installModule(key));
ipcMain.handle('modules:uninstall', (e, key) => uninstallModule(key));
ipcMain.handle('modules:fromGithub', async (e, text) => {
  const r = await installFromGithub(text);
  console.log('GH_RESULT ' + JSON.stringify(r));
  return r;
});
ipcMain.handle('picks:list', (e, opts) => getPicks(opts));
ipcMain.handle('picks:search', (e, kw) => searchGithub(kw));
ipcMain.handle('picks:translate', (e, items) => translatePicks(items));
ipcMain.handle('net:probe', () => probeGithubSpeed());
ipcMain.handle('picks:install', async (e, repo) => {
  const r = await installFromGithub(repo);
  console.log('PICK_RESULT ' + JSON.stringify(r));
  return r;
});
ipcMain.handle('app:reveal', (e, p) => { try { shell.showItemInFolder(p); } catch (err) {} return { ok: true }; });

ipcMain.handle('update:check', () => checkUpdate());
ipcMain.handle('update:apply', () => applyUpdate());

ipcMain.handle('module:updateCheck', (e, key) => checkModuleUpdate(key));
ipcMain.handle('module:updateApply', (e, key, zipPath) => applyModuleUpdate(key, zipPath || ''));
ipcMain.handle('module:pickUpdateZip', async (e, key) => {
  const r = await dialog.showOpenDialog(win, {
    title: '选择更新包',
    properties: ['openFile'],
    filters: [{ name: 'Zip 更新包', extensions: ['zip'] }]
  });
  if (r.canceled || !r.filePaths.length) return { ok: false, canceled: true };
  return { ok: true, path: r.filePaths[0] };
});

ipcMain.handle('video:start', () => startVideo());
ipcMain.handle('video:stop', () => stopVideo());

ipcMain.handle('video:openExternal', () => {
  shell.openExternal(`http://${config.video.host}:${config.video.port}`);
  return { ok: true };
});

ipcMain.handle('video:login', () => loginVideo());

ipcMain.handle('open:link', (e, url) => {
  if (/^https?:\/\//i.test(url || '')) shell.openExternal(url);
  return { ok: true };
});

function loginVideo () {
  return new Promise((resolve) => {
    const v = config.video;
    if (!v.password) return resolve({ ok: false, reason: 'no-password' });
    const body = JSON.stringify({ password: v.password });
    let req;
    try {
      req = http.request({
        host: v.host, port: v.port, path: '/api/auth', method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
      }, (res) => {
        res.resume();
        const sc = res.headers['set-cookie'];
        if (res.statusCode !== 200 || !sc || !sc.length) return resolve({ ok: false, status: res.statusCode });
        const pair = String(sc[0]).split(';')[0];
        const eq = pair.indexOf('=');
        const value = pair.slice(eq + 1);
        const exp = /expires=([^;]+)/i.exec(String(sc[0]));
        session.defaultSession.cookies.set({
          url: 'http://' + v.host + ':' + v.port + '/',
          name: pair.slice(0, eq) || 'ltv_session',
          value: value,
          path: '/',
          httpOnly: true,
          sameSite: 'lax',
          expirationDate: exp ? new Date(exp[1]).getTime() / 1000 : undefined
        }).then(() => resolve({ ok: true })).catch((e) => resolve({ ok: false, error: e.message }));
      });
    } catch (e) {
      return resolve({ ok: false, error: e.message });
    }
    req.on('error', (e) => resolve({ ok: false, error: e.message }));
    req.write(body);
    req.end();
  });
}

ipcMain.handle('config:save', (e, patch) => {
  if (patch && patch.video) config.video = Object.assign(config.video, patch.video);
  if (patch && patch.apps) {
    config.apps = Object.assign(config.apps, patch.apps);
    for (const key of Object.keys(patch.apps)) {
      if (!VENDOR_BY_KEY[key]) continue;
      const b = VENDOR_BY_KEY[key];
      const bundledExe = path.join(b.dir, b.exe);
      const v = String(patch.apps[key] || '');
      config.appUseBundled[key] = v.toLowerCase() === bundledExe.toLowerCase();
    }
  }
  if (patch && patch.appUseBundled) config.appUseBundled = Object.assign(config.appUseBundled, patch.appUseBundled);
  if (patch && patch.autoStart) config.autoStart = Object.assign(config.autoStart, patch.autoStart);
  if (patch && patch.update) config.update = Object.assign(config.update, patch.update);
  if (patch && patch.think) config.think = Object.assign(config.think, patch.think);
  if (patch && typeof patch.lang === 'string') config.lang = patch.lang;
  const ok = saveConfig();
  pushState();
  return { ok, path: CONFIG_PATH };
});

ipcMain.handle('dialog:pickExe', async (e, key) => {
  const isVideo = key === 'video';
  const res = await dialog.showOpenDialog(win, {
    title: isVideo ? '选择 LibreTV 所在文件夹' : '选择程序',
    properties: isVideo ? ['openDirectory'] : ['openFile'],
    filters: isVideo ? undefined : [{ name: '程序', extensions: ['exe'] }]
  });
  if (res.canceled || !res.filePaths.length) return { ok: false };
  const p = res.filePaths[0];
  if (isVideo) {
    config.video.dir = p;
    config.video.node = path.join(p, 'runtime', 'node', 'node.exe');
    config.video.script = path.join(p, 'app', 'server.js');
    config.video.cwd = path.join(p, 'app');
  } else {
    config.apps[key] = p;
    if (VENDOR_BY_KEY[key]) config.appUseBundled[key] = false;
  }
  saveConfig();
  pushState();
  return { ok: true, path: p };
});

ipcMain.handle('dialog:pickAnyExe', async () => {
  const res = await dialog.showOpenDialog(win, {
    title: '选择要加入 ARCA 的程序',
    properties: ['openFile'],
    filters: [{ name: '程序', extensions: ['exe'] }]
  });
  if (res.canceled || !res.filePaths.length) return { ok: false };
  return { ok: true, path: res.filePaths[0] };
});

ipcMain.handle('shell:reveal', (e, p) => {
  try {
    if (p && fs.existsSync(p)) shell.showItemInFolder(p);
    else if (p && fs.existsSync(path.dirname(p))) shell.openPath(path.dirname(p));
    return { ok: true };
  } catch (err) { return { ok: false, error: err.message }; }
});

ipcMain.handle('win:minimize', () => { if (win) win.minimize(); });
ipcMain.handle('win:toggleMaximize', () => {
  if (!win) return false;
  win.isMaximized() ? win.unmaximize() : win.maximize();
  return win.isMaximized();
});
ipcMain.handle('win:close', () => { if (win) win.close(); });
ipcMain.handle('win:isMaximized', () => (win ? win.isMaximized() : false));
ipcMain.handle('app:quitAll', () => { quitEverything(); });

/* 启动时清理上次异常退出 / 更新残留：旧版本备份目录与超过 2 小时的临时目录 */
function cleanupLeftovers () {
  try {
    for (const n of fs.readdirSync(os.tmpdir())) {
      if (!/^arca-(mod|install|update|gh|node-x|dotnet|vc)-/.test(n)) continue;
      const p = path.join(os.tmpdir(), n);
      try {
        const st = fs.statSync(p);
        if (Date.now() - st.mtimeMs < 2 * 3600 * 1000) continue;
        fs.rmSync(p, { recursive: true, force: true });
      } catch (e) {}
    }
  } catch (e) {}
  try {
    for (const key of Object.keys(VENDOR_BY_KEY)) {
      const dir = VENDOR_BY_KEY[key].dir;
      const parent = path.dirname(dir);
      const base = path.basename(dir);
      for (const n of fs.readdirSync(parent)) {
        if (!(n.startsWith(base + '.old-') || n.startsWith(base + '.new-'))) continue;
        const p = path.join(parent, n);
        try { if (fs.statSync(p).isDirectory()) fs.rmSync(p, { recursive: true, force: true }); } catch (e) {}
      }
    }
  } catch (e) {}
}

/* ---------- 生命周期 ---------- */

function quitEverything () {
  stopVideo();
  if (tray) { tray.destroy(); tray = null; }
  app.quit();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
  });

  app.whenReady().then(() => {
    app.setAppUserModelId('com.arca.desktop');
    createSplash();
    createWindow();

    const trayIcon = nativeImage.createFromPath(ICON_PATH);
    if (!trayIcon.isEmpty()) {
      tray = new Tray(trayIcon.resize({ width: 16, height: 16 }));
      tray.setToolTip('ARCA');
      tray.setContextMenu(Menu.buildFromTemplate([
        { label: '显示主界面', click: () => { if (win) { win.show(); win.focus(); } } },
        { label: '停止影视服务', click: () => stopVideo() },
        { type: 'separator' },
        { label: '退出 ARCA', click: () => quitEverything() }
      ]));
      tray.on('click', () => { if (win) { win.show(); win.focus(); } });
    }

    if (config.autoStart.video) startVideo();
    for (const key of ['music', 'files', 'speed', 'tune']) {
      if (config.autoStart[key]) launchApp(key, false);
    }
    for (const x of (config.extra || [])) {
      if (config.autoStart[x.key]) launchApp(x.key, false);
    }

    // 定时刷新状态，保证外部启动/关闭也能显示
    setInterval(() => pushState(), 5000);

    // 启动后静默检查更新（不打扰，只在有新版时提示），之后每 6 小时复查一次 GitHub
    if (config.update && config.update.autoCheck) {
      setTimeout(async () => {
        const r = await checkUpdate();
        if (win && !win.isDestroyed()) win.webContents.send('update:available', r);
      }, 6000);
      setInterval(async () => {
        try {
          const r = await checkUpdate();
          if (win && !win.isDestroyed() && r && r.ok && r.hasUpdate) win.webContents.send('update:available', r);
        } catch (e) {}
      }, 6 * 60 * 60 * 1000);
    }

    // 启动先测 GitHub 连通性：挑出最快的镜像，慢就直接走镜像
    setTimeout(() => { probeGithubSpeed().catch(() => {}); }, 1800);

    // 清理上次更新 / 异常退出留下的临时目录与旧版本备份
    setTimeout(() => { try { cleanupLeftovers(); } catch (e) {} }, 4000);

    // 内置程序的自动检查（启动 10 秒后 + 每 6 小时）
    startModuleAutoCheck();
  });

  app.on('window-all-closed', () => { quitEverything(); });
  app.on('before-quit', () => { stopVideo(); });
}

