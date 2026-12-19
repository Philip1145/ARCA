'use strict';

const api = window.arca;
let S = null;
let current = { type: 'home', key: null };
let hiddenSig = '';
let videoWebview = null;
let webWebview = null;
let videoLoading = false;
const aboutTried = new Set();

const STATUS = {
  running: { text: '运行中', cls: 'on' },
  external: { text: '外部运行', cls: 'ext' },
  starting: { text: '启动中', cls: 'ext' },
  web: { text: '网页', cls: 'ext' },
  missing: { text: '未安装', cls: 'miss' },
  stopped: { text: '未运行', cls: '' }
};

const TIPS = {
  video: [
    '影视站已内置在 ARCA 里（含便携 Node），不依赖电脑上是否装过 LibreTV。',
    '片源不含在软件里：进 LibreTV 的「设置 → 源管理」添加 Apple CMS 点播接口或 M3U 直播源。',
    '默认只监听 127.0.0.1，仅本机可访问；要局域网共享可在设置里改成 0.0.0.0。',
    '关掉服务或退出 ARCA，后台 node 进程会一起结束。'
  ],
  music: [
    'Folia 是全屏沉浸式歌词播放器，播放时歌词本身就是主画面动画。',
    '它已经是内置副本（vendor\\folia），电脑上不装 Folia 也能启动；本页可单独检查更新或导入更新包。',
    '首次使用请导入本地音乐文件夹，或登录网易云 / 酷狗账号。'
  ],
  files: [
    'Filee 是文件总管：PDF、Office、CAD、图片、压缩包、电子书都能直接预览。',
    '内置副本在 vendor\\filee，不依赖外部安装；想换成自己那份，可在设置页指定路径。',
    '带资源管理器右键菜单扩展，装好后可在右键里直接打开。'
  ],
  speed: [
    'OpenSpeedy 通过注入修改目标进程的时间流速，需要管理员权限才能生效。',
    '内置副本在 vendor\\openspeedy；普通启动后若无法变速，请改用「管理员启动」。',
    '建议只对单机游戏、模拟器、老游戏使用。'
  ],
  tune: [
    'Pavise 负责游戏资源调度：CPU 亲和性、进程优先级，以及 RTSS 帧率联动。',
    '内置副本在 vendor\\pavise；调整其他进程优先级需要管理员权限，失败时请用「管理员启动」。',
    '首次使用需在它自己的界面里选中游戏并保存配置。'
  ]
};

const TIPS_EXTRA_APP = [
  '这是你自己加进来的程序，ARCA 只负责启动、状态与收尾，不改动它本身。',
  '想换位置：到设置页这一行的路径上重新选择即可。',
  '不需要了可以在本页直接「移除」，只从 ARCA 里摘掉，不会删除程序。'
];
const TIPS_EXTRA_WEB = [
  '网页模块会在窗口内嵌打开，工具栏可以刷新、回退、用外部浏览器打开。',
  '适合把常逛的站点、在线文档、自建服务收进同一个窗口。',
  '要改地址：到设置页「网页模块」里编辑，或移除后重新添加。'
];
const TIPS_EXTRA_GH = [
  '这个工具是从 GitHub 仓库装进 vendor 的副本，不依赖电脑上装过原软件。',
  '要更新：在设置页或推荐页重新粘贴同一个仓库地址，会覆盖成最新发布包。',
  '不需要了可以「移除」，只从 ARCA 里摘掉，不会删除 GitHub 上的项目。'
];

/* ---------- 小工具 ---------- */
function el (html) {
  const t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}
function toast (msg, isErr) {
  const box = document.getElementById('toast');
  box.textContent = msg;
  box.className = 'toast show' + (isErr ? ' err' : '');
  clearTimeout(box._t);
  box._t = setTimeout(() => { box.className = 'toast'; }, 3200);
}
function statusSpan (st, m) {
  if (st === 'missing' && m && m.recommends) {
    return '<span class="idx-state miss"><span class="dot"></span>待下载</span>';
  }
  const s = STATUS[st] || STATUS.stopped;
  return `<span class="idx-state ${s.cls}"><span class="dot"></span>${s.text}</span>`;
}
function mod (key) { return S.modules.find((m) => m.key === key); }
function esc (v) { return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'); }
function pad (n) { return n < 10 ? '0' + n : String(n); }
function isBuiltinWeb (m) { return m.kind === 'web'; }

/* ---------- 弹窗 ---------- */
function openModal (title, bodyHtml, okText) {
  const mask = document.getElementById('modalMask');
  document.getElementById('modalHead').textContent = title;
  document.getElementById('modalBody').innerHTML = bodyHtml;
  document.getElementById('modalOk').textContent = okText || '确定';
  mask.hidden = false;
  const first = mask.querySelector('input');
  if (first) first.focus();
  return mask;
}
function closeModal () { document.getElementById('modalMask').hidden = true; }

/* ---------- 导航 ---------- */
function renderNav () {
  const items = [{ key: '__home', num: '00', label: '总览', sub: 'OVERVIEW' }]
    .concat(S.modules.map((m, i) => ({ key: m.key, num: pad(i + 1), label: m.en, sub: m.title, icon: m.iconData || '', extra: m.extra })))
    .concat([{ key: '__settings', num: pad(S.modules.length + 1), label: '设置', sub: 'SETUP' }])
    .concat([{ key: '__picks', num: '★', label: '推荐', sub: 'PICKS · 每日刷新', pinned: true }]);

  const nav = document.getElementById('nav');
  nav.innerHTML = '';
  for (const it of items) {
    const m = S.modules.find((x) => x.key === it.key);
    const on = m && (m.status === 'running' || m.status === 'external' || m.status === 'starting');
    const active = (it.key === '__home' && current.type === 'home') ||
                   (it.key === '__settings' && current.type === 'settings') ||
                   (it.key === '__picks' && current.type === 'picks') ||
                   (it.key === current.key && (current.type === 'module' || current.type === 'video' || current.type === 'web'));
    const canHide = !!(m && m.recommends && !m.exists && !it.pinned);
    const node = el(`<div class="nav-item ${active ? 'active' : ''} ${it.pinned ? 'pinned' : ''}">
      <span class="nav-num">${it.num}</span>
      <span class="nav-text">
        <span class="nav-label">${it.icon ? `<img class="nav-ico" src="${it.icon}" alt="" />` : ''}${esc(it.label)}${it.key === '__settings' && S.app && S.app.updateHasUpdate ? `<span class="nav-arrow" title="发现新版本${S.app.updateLatest ? ' v' + esc(S.app.updateLatest) : ''}，点击查看">↑</span>` : ''}${m && m.recommends && !m.exists ? '<i class="nav-tag rec">作者推荐</i>' : (m && (m.bundled || m.bundledExtra) ? '<i class="nav-tag built">内置</i>' : '')}${m && m.modHasUpdate ? '<i class="nav-tag new">可更新</i>' : ''}${it.extra && !(m && m.bundledExtra) ? '<i class="nav-tag">+</i>' : ''}</span>
        <span class="nav-sub">${esc(it.sub)}</span>
      </span>
      ${m ? `<span class="nav-dot ${on ? 'on' : (m.status === 'missing' ? 'off' : '')}"></span>` : ''}
      ${canHide ? `<button class="nav-x" title="从左侧移除，可在设置里恢复">×</button>` : ''}
    </div>`);
    node.addEventListener('click', () => go(it.key));
    const xb = node.querySelector('.nav-x');
    if (xb) {
      xb.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        const r = await api.hideModule(it.key);
        if (r && r.ok) {
          toast('已从左侧移除 ' + it.label + '，设置页可以恢复');
          if (current.key === it.key) go('__home');
        } else {
          toast((r && r.error) || '移除失败', true);
        }
      });
    }
    nav.appendChild(node);
  }

  const tb = document.getElementById('tbStatus');
  tb.textContent = S.running > 0 ? `${S.running} / ${S.total} ACTIVE` : 'ALL IDLE';
  document.getElementById('railVer').textContent = 'v' + S.app.version;
}

/* ---------- 装饰 ---------- */
function headDecor () {
  return '<div class="head-decor" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>';
}
function paintDecor () {
  const dyn = document.getElementById('pageDynamic');
  if (!dyn) return;
  if (dyn.querySelector('.page-slash')) return;
  dyn.insertBefore(el('<div class="page-slash" aria-hidden="true"></div>'), dyn.firstChild);
}

/* ---------- 首页 ---------- */
function progHtml (key) {
  return `<div class="row-prog" data-prog="${key}"><div class="row-prog-track"><i></i></div><span class="row-prog-text">准备中…</span></div>`;
}

function renderHome () {
  const wrap = document.getElementById('pageDynamic');
  wrap.innerHTML = '';
  const ready = S.modules.filter((m) => m.exists && m.kind !== 'web').length;
  const total = S.modules.filter((m) => m.kind !== 'web').length;
  const hero = el(`<div class="hero">
    <div class="hero-decor" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>
    <div class="hero-main">
      <div class="eyebrow">ARCA — EVERYTHING IN ONE WINDOW</div>
      <h1>ALL<br><em>IN ONE</em></h1>
    </div>
    <div class="hero-actions">
      <div class="hero-count"><b>${ready}</b><i>／ ${total}</i></div>
      <div class="btn-row">
        <button class="btn ink" id="startAll">全部启动</button>
        <button class="btn quiet" id="stopAll">全部停止</button>
      </div>
    </div>
  </div>`);

  paintDecor();
  const index = el('<div class="index"></div>');
  index.appendChild(el(`<div class="idx-head">
    <span>NO.</span><span>器件</span><span>说明</span><span>状态</span><span></span>
  </div>`));

  S.modules.forEach((m, i) => {
    const isVideo = m.kind === 'server';
    const isWeb = m.kind === 'web';
    const missing = m.status === 'missing';
    const running = !isWeb && m.status !== 'stopped' && !missing;
    const install = m.install || null;

    let acts;
    if (isWeb) {
      acts = `<button class="btn small ink" data-act="enter" data-key="${m.key}">打开网页</button>`;
    } else if (missing) {
      acts = `${m.recommends
        ? `<button class="btn small ink" data-act="install" data-key="${m.key}">下载${m.sizeNote ? ' · ' + esc(m.sizeNote) : ''}</button>`
        : ''}
        <button class="btn small quiet" data-act="locate" data-key="${m.key}">指定路径</button>`;
    } else if (running) {
      acts = `<button class="btn small ink" data-act="enter" data-key="${m.key}">${isVideo ? '进入播放' : '前台显示'}</button>
              <button class="btn small quiet" data-act="stop" data-key="${m.key}">停止</button>`;
    } else {
      acts = `<button class="btn small ink" data-act="launch" data-key="${m.key}">${isVideo ? '启动服务' : '启动'}</button>`;
    }

    const note = missing && m.recommends
      ? (m.sizeNote ? `约 ${m.sizeNote} · 从 GitHub 下载` : '从 GitHub 下载')
      : (missing ? '可以指定本机路径' : '');
    const row = el(`<div class="row ${missing ? 'is-missing' : ''}" data-key="${m.key}">
      <div class="idx-num">${pad(i + 1)}</div>
      <div class="idx-name"><h3>${esc(m.title)}</h3><span class="idx-en">${esc(m.en)}</span></div>
      <div class="idx-desc"><span>${esc(m.desc)}</span>${note ? `<span class="idx-size">${esc(note)}</span>` : ''}${progHtml(m.key)}</div>
      <div>${statusSpan(m.status, m)}</div>
      <div class="idx-acts">${acts}<span class="row-arrow">→</span></div>
    </div>`);
    row.addEventListener('click', (ev) => {
      if (ev.target.closest('[data-act]')) return;
      go(m.key);
    });
    index.appendChild(row);
    if (install && (install.running || install.phase === 'download' || install.phase === 'extract' || install.phase === 'env')) paintRowProg(m.key, install);
  });

  wrap.appendChild(hero);
  wrap.appendChild(index);

  wrap.querySelector('#startAll').addEventListener('click', startAll);
  wrap.querySelector('#stopAll').addEventListener('click', stopAll);
  wrap.querySelectorAll('[data-act]').forEach((b) => {
    b.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const key = b.dataset.key;
      const act = b.dataset.act;
      if (act === 'launch') launchModule(key);
      else if (act === 'stop') stopModule(key);
      else if (act === 'enter') enterModule(key);
      else if (act === 'admin') launchAdmin(key);
      else if (act === 'locate') locateModule(key);
      else if (act === 'install') installModule(key);
    });
  });
}

function paintRowProg (key, s) {
  const box = document.querySelector(`#pageDynamic [data-prog="${key}"]`);
  if (!box) return;
  if (!s) { box.classList.remove('on'); return; }
  const on = ['download', 'extract', 'env', 'resolve'].includes(s.phase) || (s.running && s.phase !== 'done');
  box.classList.toggle('on', on);
  const bar = box.querySelector('i');
  const txt = box.querySelector('.row-prog-text');
  if (bar) bar.style.width = Math.max(2, Math.min(100, s.pct || 0)) + '%';
  if (txt) txt.textContent = s.line || s.phase || '';
}

async function installModule (key) {
  const m = mod(key);
  if (!m) return;
  toast('开始下载 ' + m.en);
  const r = await api.install(key);
  if (!r || !r.ok) {
    toast('安装失败：' + ((r && r.error) || '未知错误'), true);
    paintRowProg(key, null);
    return;
  }
  toast(m.en + ' 已安装 v' + (r.version || ''));
  S = await api.getState();
  renderNav();
  if (current.type === 'home') renderHome();
  else if (current.type === 'module' && current.key === key) renderModule(key);
  else if (current.type === 'settings') renderSettings();
  else if (current.type === 'picks') { renderNav(); paintPicks(); }
}
/* ---------- 模块详情 ---------- */
function renderModule (key) {
  const m = mod(key);
  const idx = S.modules.indexOf(m) + 1;
  const wrap = document.getElementById('pageDynamic');
  const isVideo = m.kind === 'server';
  const isWeb = m.kind === 'web';
  const missing = m.status === 'missing';
  const running = !isWeb && m.status !== 'stopped' && !missing;
  const tips = m.extra ? (isWeb ? TIPS_EXTRA_WEB : (m.repo ? TIPS_EXTRA_GH : TIPS_EXTRA_APP)) : (TIPS[key] || []);

  wrap.innerHTML = '';
  paintDecor();
  const detail = el(`<div class="detail">
    <div class="detail-head">
      ${headDecor()}
      <div class="detail-num">${pad(idx)}</div>
      <div>
        <div class="detail-en">${esc(m.en)} — ${esc(m.title)}</div>
        <div class="detail-title">${esc(m.title)}</div>
        <div class="detail-desc">${esc(m.desc)}</div>
      </div>
      <div class="detail-side">
        ${statusSpan(m.status, m)}
        <div class="detail-actions">
          ${isWeb
            ? `<button class="btn small ink" data-act="enter" data-key="${key}">打开网页</button>`
            : missing
              ? `${m.recommends ? `<button class="btn small ink" data-act="install" data-key="${key}">下载并安装${m.sizeNote ? ' · ' + esc(m.sizeNote) : ''}</button>` : ''}
                 <button class="btn small quiet" data-act="locate" data-key="${key}">指定路径</button>
                 ${m.download ? `<button class="btn small quiet" data-act="download" data-key="${key}">去官网</button>` : ''}`
              : running
                ? `<button class="btn small ink" data-act="enter" data-key="${key}">${isVideo ? '进入播放' : '前台显示'}</button>
                   <button class="btn small quiet" data-act="stop" data-key="${key}">停止</button>`
                : `<button class="btn small ink" data-act="launch" data-key="${key}">${isVideo ? '启动服务' : '启动'}</button>`}
          ${(m.elevate && !isWeb && !missing) ? `<button class="btn small quiet" data-act="admin" data-key="${key}">管理员启动</button>` : ''}
          ${!isWeb ? `<button class="btn small quiet" data-act="reveal" data-key="${key}">所在文件夹</button>` : ''}
          ${m.recommends && m.exists && !isWeb ? `<button class="btn small quiet danger" data-act="uninstall" data-key="${key}">卸载</button>` : ''}
          ${m.extra ? `<button class="btn small quiet danger" data-act="remove" data-key="${key}">移除</button>` : ''}
        </div>
      </div>
    </div>

    <div class="detail-body">
      <div>
        <div class="col-title">INSTALLATION · 安装信息</div>
        ${isWeb
          ? `<div class="kv-row"><span class="kv-key">网页地址</span><span class="kv-val">${esc(m.exe)}</span></div>
             <div class="kv-row"><span class="kv-key">呈现方式</span><span class="kv-val">窗口内嵌（webview）</span></div>`
          : `<div class="kv-row"><span class="kv-key">程序路径</span><span class="kv-val">${esc(m.exe || '—')}</span></div>
             <div class="kv-row"><span class="kv-key">文件状态</span><span class="kv-val">${m.exists ? (isVideo ? '内置服务文件齐全' : '已找到可执行文件') : '未找到，可指定路径'}</span></div>`}
        ${m.extra && !isWeb ? `
          ${m.repo ? `<div class="kv-row"><span class="kv-key">来源仓库</span><span class="kv-val">${esc(String(m.repo).replace(/^https?:\/\//, ''))}</span></div>` : ''}
          ${m.version ? `<div class="kv-row"><span class="kv-key">已装版本</span><span class="kv-val">v${esc(m.version)}</span></div>` : ''}
          ${m.addedAt ? `<div class="kv-row"><span class="kv-key">安装时间</span><span class="kv-val">${esc(String(m.addedAt).slice(0, 10))}</span></div>` : ''}` : ''}
        ${isVideo ? `<div class="kv-row"><span class="kv-key">服务地址</span><span class="kv-val">${esc(S.video.url)}</span></div>
          <div class="kv-row"><span class="kv-key">访问密码</span><span class="kv-val">${esc(S.video.password)}</span></div>` : ''}
      </div>
      <div>
        <div class="col-title">NOTES · 使用须知</div>
        <ul class="tips">${tips.map((t, i) => `<li><span>${pad(i + 1)}</span><span>${esc(t)}</span></li>`).join('')}</ul>
      </div>
      ${m.extra && !isWeb ? `<div class="extra-about" style="grid-column:1/-1">
        <div class="extra-about-head">
          <div class="col-title">ABOUT · 介绍</div>
          <div class="extra-about-actions">
            ${m.repo ? `<button class="btn small quiet" data-act="repo" data-key="${key}">打开仓库</button>` : ''}
            ${m.repo ? `<button class="btn small quiet" data-act="about" data-key="${key}">${m.about ? (m.about.descZh ? '重新翻译' : '翻译简介') : '读取仓库简介'}</button>` : ''}
          </div>
        </div>
        <p class="extra-about-desc" id="extraAboutDesc">${m.about
          ? esc(m.about.descZh || m.about.desc || '这个仓库没有填写简介。')
          : (m.repo ? '正在从 GitHub 读取仓库简介…' : esc(m.desc || '这个模块还没有简介。'))}</p>
        ${m.about && m.about.descZh && m.about.desc ? `<p class="extra-about-origin">${esc(m.about.desc)}</p>` : ''}
        ${m.about ? `<div class="extra-facts">
          ${m.about.stars ? `<span>★ ${esc(m.about.stars)}</span>` : ''}
          ${m.about.language ? `<span>${esc(m.about.language)}</span>` : ''}
          ${m.about.license ? `<span>${esc(m.about.license)}</span>` : ''}
          ${m.version ? `<span>v${esc(m.version)}</span>` : ''}
          ${m.addedAt ? `<span>装于 ${esc(String(m.addedAt).slice(0, 10))}</span>` : ''}
          ${(m.about.topics || []).slice(0, 4).map((t) => `<span>${esc(t)}</span>`).join('')}
        </div>` : ''}
      </div>` : ''}
      ${m.recommends && !m.exists ? `<div class="install-panel">
        <div class="install-head">
          <div class="install-name">${esc(m.en)} 还没装</div>
          <div class="install-meta">${esc(m.repo || 'github.com')}</div>
        </div>
        <div class="install-desc">${esc(m.desc)}。点下面的按钮，ARCA 会挑最快的 GitHub 镜像把最新发布包拉下来，自动解包、换掉 vendor 里的副本，需要运行环境的会顺带部署。</div>
        <div class="install-facts">
          <div class="install-fact"><b>${esc(m.sizeNote || '未知')}</b><span>下载体积</span></div>
          <div class="install-fact"><b>${esc(m.license || '见仓库')}</b><span>许可</span></div>
          <div class="install-fact"><b>${esc(m.install && m.install.version ? 'v' + m.install.version : '最新版')}</b><span>线上版本</span></div>
          <div class="install-fact"><b>${m.envNode ? 'Node 运行时' : '免运行时'}</b><span>环境</span></div>
        </div>
        <div class="install-actions">
          <button class="btn small ink" data-act="install" data-key="${key}">下载并安装</button>
          <button class="btn small quiet" data-act="locate" data-key="${key}">用本机已装好的</button>
          ${m.repo ? `<button class="btn small quiet" data-act="repo" data-key="${key}">查看仓库</button>` : ''}
        </div>
        <div class="install-prog" id="instProg"><div class="install-prog-track"><i id="instBar"></i></div><span class="install-prog-text" id="instText">准备中…</span></div>
      </div>` : ''}
      ${(m.bundled || (m.extra && m.kind === 'app' && m.repo)) ? `<div class="mod-up">
        <div class="col-title">UPDATE · 本地副本更新</div>
        <div class="kv-row"><span class="kv-key">已装版本</span><span class="kv-val">v${esc(m.extra ? (m.version || '—') : (m.bundledVersion || '—'))}</span></div>
        ${m.modHasUpdate ? `<div class="kv-row"><span class="kv-key">线上版本</span><span class="kv-val up-text">v${esc(m.modLatest)} · 可更新</span></div>` : `<div class="kv-row"><span class="kv-key">线上版本</span><span class="kv-val">${m.modCheckedAt ? '已是最新' : '尚未检查'}</span></div>`}
        <div class="kv-row"><span class="kv-key">分发方式</span><span class="kv-val">从 GitHub 安装到程序目录（vendor），不依赖外部安装</span></div>
        <div class="up-actions">
          <button class="btn small ${m.modHasUpdate ? 'ink' : 'quiet'}" data-act="monline" data-key="${key}">在线更新</button>
          <button class="btn small quiet" data-act="mcheck" data-key="${key}">检查更新</button>
          <button class="btn small quiet" data-act="mzip" data-key="${key}">导入更新包</button>
        </div>
        <div class="up-line" id="modUpLine">在线更新会从 GitHub 重新拉最新发布包并替换 vendor 里的副本；也可以导入本地 zip / exe 整包替换。</div>
        <div class="up-progress" id="modUpProg2"><div class="up-progress-track"><i id="modUpBar2"></i></div><span class="up-progress-text">准备中…</span></div>
      </div>` : ''}
      ${isVideo && S.video.logs.length ? `<div class="logs" style="grid-column:1/-1">
        <div class="col-title">SERVICE LOG · 服务日志</div>
        <div class="log-body">${esc(S.video.logs.join('\n'))}</div>
      </div>` : ''}
    </div>
    <div class="detail-foot">
      <span>ARCA · EVERYTHING IN ONE</span>
      <span>MODULE ${pad(idx)} / ${pad(S.total)}</span>
    </div>
  </div>`);
  wrap.appendChild(detail);
  detail.querySelectorAll('[data-act]').forEach((b) => {
    b.addEventListener('click', () => {
      const k = b.dataset.key;
      const act = b.dataset.act;
      if (act === 'launch') launchModule(k);
      else if (act === 'stop') stopModule(k);
      else if (act === 'enter') enterModule(k);
      else if (act === 'admin') launchAdmin(k);
      else if (act === 'reveal') api.reveal(mod(k).exe);
      else if (act === 'locate') locateModule(k);
      else if (act === 'download') api.openLink(mod(k).download);
      else if (act === 'remove') removeModule(k);
      else if (act === 'install') installModule(k);
      else if (act === 'uninstall') uninstallModule(k);
      else if (act === 'repo') api.openLink(mod(k).repo);
      else if (act === 'mcheck') moduleCheck(k);
      else if (act === 'monline') moduleOnline(k);
      else if (act === 'mzip') moduleImport(k);
      else if (act === 'about') {
        const d = document.getElementById('extraAboutDesc');
        if (d) d.textContent = '正在从 GitHub 读取仓库简介…';
        if (api.moduleAbout) {
          api.moduleAbout(k).then((r) => {
            if (r && r.ok) return;
            const n = document.getElementById('extraAboutDesc');
            if (n) n.textContent = '读不到仓库简介：' + ((r && r.error) || '未知错误');
          }).catch(() => {});
        }
      }
    });
  });

  if (m.extra && !isWeb && m.repo && api.moduleAbout && (!m.about || !m.about.descZh) && !aboutTried.has(key)) {
    aboutTried.add(key);
    api.moduleAbout(key).then((r) => {
      if (r && r.ok) return;
      const d = document.getElementById('extraAboutDesc');
      if (d) d.textContent = '暂时读不到仓库简介（' + ((r && r.error) || '网络不可用') + '），可以点「读取仓库简介」重试。';
    }).catch(() => {
      const d = document.getElementById('extraAboutDesc');
      if (d) d.textContent = '暂时读不到仓库简介，可以点「读取仓库简介」重试。';
    });
  }
}

/* ---------- 影视页 ---------- */
function buildVideoPage () {
  const page = document.getElementById('pageVideo');
  page.innerHTML = '';
  const bar = el(`<div class="video-bar">
    <button class="btn small quiet" id="vBack">← 总览</button>
    <span class="video-url">${esc(S.video.url)}</span>
    <span class="video-pw">PASSWORD <b>${esc(S.video.password)}</b></span>
    <span class="spacer"></span>
    <button class="btn small quiet" id="vReload">刷新</button>
    <button class="btn small quiet" id="vBrowser">浏览器打开</button>
    <button class="btn small seal" id="vStop">停止服务</button>
  </div>`);
  const stage = el(`<div class="video-stage">
    <div class="video-empty" id="vEmpty">
      <div class="big">影</div>
      <p id="vEmptyText">${S.video.running ? '服务已在运行' : '服务未启动'}</p>
      <p class="video-note">启动后这里会直接变成影视站窗口。片源需在 LibreTV 的「设置 → 源管理」里自行添加。</p>
    </div>
  </div>`);
  page.appendChild(bar);
  page.appendChild(stage);

  bar.querySelector('#vBack').addEventListener('click', () => go('__home'));
  bar.querySelector('#vReload').addEventListener('click', async () => {
    await api.videoLogin().catch(() => {});
    if (videoWebview) videoWebview.reload();
    else attachWebview();
  });
  bar.querySelector('#vBrowser').addEventListener('click', () => api.openVideoExternal());
  bar.querySelector('#vStop').addEventListener('click', async () => {
    await api.stop('video');
    detachWebview();
    const t = document.getElementById('vEmptyText');
    if (t) t.textContent = '服务已停止';
    go('__home');
  });
}

function detachWebview () {
  if (videoWebview) { videoWebview.remove(); videoWebview = null; }
  const stage = document.querySelector('#pageVideo .video-stage');
  if (stage && !document.getElementById('vEmpty')) {
    stage.appendChild(el(`<div class="video-empty" id="vEmpty">
      <div class="big">影</div><p id="vEmptyText">服务已停止</p>
      <p class="video-note">点「启动服务」或「全部启动」重新拉起影视站。</p></div>`));
  }
}

function attachWebview () {
  const stage = document.querySelector('#pageVideo .video-stage');
  if (!stage || !S.video.running) return;
  const empty = document.getElementById('vEmpty');
  if (empty) empty.remove();
  if (videoWebview) { videoWebview.src = S.video.url; return; }
  api.videoLogin().catch(() => {});
  videoWebview = document.createElement('webview');
  videoWebview.setAttribute('src', S.video.url);
  videoWebview.addEventListener('did-fail-load', () => {
    const s = document.querySelector('#pageVideo .video-stage');
    if (s && !document.getElementById('vEmpty')) {
      s.appendChild(el(`<div class="video-empty" id="vEmpty">
        <div class="big">影</div><p id="vEmptyText">页面加载失败</p>
        <p class="video-note">服务可能在启动中，稍等两三秒点「刷新」；若仍失败，到详情页看服务日志。</p></div>`));
    }
  });
  stage.appendChild(videoWebview);
}

async function openVideo () {
  document.getElementById('pageDynamic').innerHTML = '';
  document.getElementById('pageVideo').hidden = false;
  const t = document.getElementById('vEmptyText');
  if (t && !S.video.running) t.textContent = '正在启动本地影视服务…';
  if (!S.video.running) {
    videoLoading = true;
    const r = await api.launch('video');
    videoLoading = false;
    if (!r.ok) { toast(r.error || '服务启动失败', true); return; }
    S = await api.getState();
    renderNav();
  }
  if (current.type === 'video') attachWebview();
}

/* ---------- 网页模块页 ---------- */
function openWebPage (key) {
  const m = mod(key);
  const page = document.getElementById('pageWeb');
  page.innerHTML = '';
  const url = m.exe;

  const bar = el(`<div class="video-bar">
    <button class="btn small quiet" id="wBack">← 总览</button>
    <span class="video-url">${esc(m.title)}</span>
    <span class="video-pw">${esc(url)}</span>
    <span class="spacer"></span>
    <button class="btn small quiet" id="wReload">刷新</button>
    <button class="btn small quiet" id="wBrowser">浏览器打开</button>
  </div>`);
  const stage = el('<div class="video-stage" id="wStage"></div>');
  page.appendChild(bar);
  page.appendChild(stage);

  if (webWebview) { webWebview.remove(); webWebview = null; }
  if (!url) {
    stage.appendChild(el(`<div class="video-empty"><div class="big">网</div>
      <p>还没有设置网址</p><p class="video-note">到设置页给这个模块填一个地址。</p></div>`));
  } else {
    webWebview = document.createElement('webview');
    webWebview.setAttribute('src', url);
    webWebview.addEventListener('did-fail-load', () => {
      const s = document.getElementById('wStage');
      if (s && !s.querySelector('.video-empty')) {
        s.appendChild(el(`<div class="video-empty"><div class="big">网</div>
          <p>页面加载失败</p><p class="video-note">确认地址可访问，或在外部浏览器里打开试试。</p></div>`));
      }
    });
    stage.appendChild(webWebview);
  }

  bar.querySelector('#wBack').addEventListener('click', () => go('__home'));
  bar.querySelector('#wReload').addEventListener('click', () => { if (webWebview) webWebview.reload(); });
  bar.querySelector('#wBrowser').addEventListener('click', () => api.openLink(url));
}

/* ---------- 设置 ---------- */
function renderSettings () {
  const wrap = document.getElementById('pageDynamic');
  document.getElementById('pageVideo').hidden = true;
  document.getElementById('pageWeb').hidden = true;
  const c = S.config;

  const rows = [
    { key: 'video', label: '影视目录', value: c.video.dir, pick: 'video' },
    { key: 'node', label: 'Node 运行时', value: c.video.node, mono: true },
    { key: 'music', label: 'Folia', value: c.apps.music, pick: 'music' },
    { key: 'files', label: 'Filee', value: c.apps.files, pick: 'files' },
    { key: 'speed', label: 'OpenSpeedy', value: c.apps.speed, pick: 'speed' },
    { key: 'tune', label: 'Pavise', value: c.apps.tune, pick: 'tune' }
  ];

  const extras = (c.extra || []);
  const hiddenList = S.hidden || [];

  wrap.innerHTML = '';
  paintDecor();
  const box = el(`<div>
    <div class="page-head">
      ${headDecor()}
      <div class="eyebrow">SETUP · 设置</div>
      <h1>路径、更新与扩展</h1>
      <p>五个推荐工具默认都是未安装的，点「下载」才会从 GitHub 装进程序目录；装好之后这里能看到它们的路径与更新入口，下面还有从 GitHub 直接添加工具的入口。</p>
    </div>

    <div class="set-section">
      <h3>LANGUAGE · 语言</h3>
      <div class="set-row"><label>界面语言</label>
        <select class="set-select" id="langSel">
          <option value="" ${!c.lang ? 'selected' : ''}>跟随系统 / Follow system</option>
          <option value="zh-CN" ${c.lang === 'zh-CN' ? 'selected' : ''}>简体中文</option>
          <option value="en" ${c.lang === 'en' ? 'selected' : ''}>English</option>
        </select>
        <span class="set-hint">切换后立即生效；英文界面还在补齐，术语尽量保持原样。推荐页的「译成本机语言」也会按这里来。</span>
      </div>
    </div>

    <div class="set-section">
      <h3>NETWORK · GitHub 连通性</h3>
      <div class="set-row"><label>当前线路</label>
        <span class="kv-inline" id="netBest">${esc((S.net && S.net.best) ? S.net.best + ' · ' + S.net.bestKbps + ' KB/s' : '还没测速')}</span>
        <button class="btn small quiet" id="netProbe">重新测速</button>
      </div>
      <div class="set-row"><label></label><span class="set-hint" style="grid-column:2/-1" id="netDetail">${esc((S.net && S.net.results && S.net.results.length) ? S.net.results.map((x) => x.label + ' ' + (x.ok ? x.kbps + ' KB/s' : '失败')).join(' · ') : '启动 2 秒后会自动测一遍：直连快就直连，慢了自动改走最快的镜像。')}</span></div>
    </div>

    <div class="set-section">
      <h3>PROGRAM PATHS · 程序位置</h3>
      <div id="pathGrid"></div>
    </div>

    <div class="set-section">
      <h3>MODULE UPDATES · 已装工具的更新</h3>
      <div class="set-row"><label>批量操作</label>
        <span class="up-line" style="grid-column:2/3;margin-top:0">先查 GitHub 最新版，再把有更新的工具逐个下载替换。</span>
        <button class="btn small ink" id="modUpAll">一键在线更新</button>
      </div>
      <div id="modUpGrid"></div>
      <div class="up-progress" id="modUpProg"><div class="up-progress-track"><i id="modUpBar"></i></div><span class="up-progress-text">准备中…</span></div>
      <div class="set-row"><label></label><span class="up-line" id="modUpMsg" style="grid-column:2/-1">检查更新会实时问 GitHub；打开窗口 10 秒后自动查一遍（包含后加的 GitHub 工具），之后每 6 小时一次，有新版会在左栏标「可更新」。</span></div>
    </div>

    ${hiddenList.length ? `<div class="set-section">
      <h3>RECOMMENDED · 推荐工具</h3>
      <div id="hiddenGrid"></div>
    </div>` : ''}

    <div class="set-section">
      <h3>VIDEO SERVICE · 影视服务</h3>
      <div class="set-row"><label>监听地址</label><input type="text" id="vHost" value="${esc(c.video.host)}" /><span></span></div>
      <div class="set-row"><label>端口</label><input type="number" id="vPort" value="${esc(c.video.port)}" /><span></span></div>
      <div class="set-row"><label>访问密码</label><input type="text" id="vPass" value="${esc(c.video.password)}" /><span></span></div>
      <div class="set-row"><label></label><span class="set-hint" style="grid-column:2/-1">改成 0.0.0.0 可让同一局域网的其他设备访问（密码在网络中是明文传输，别暴露到公网）。</span></div>
    </div>

    <div class="set-section">
      <h3>GITHUB · 从仓库装工具</h3>
      <div class="set-row"><label>仓库地址</label>
        <input type="text" id="ghInput" placeholder="owner/repo，或 github.com/owner/repo/releases/download/…/xxx.zip" />
        <button class="btn small ink" id="ghAdd">下载并装进 ARCA</button>
      </div>
      <div class="set-row"><label></label>
        <span class="set-hint" id="ghLine" style="grid-column:2/-1">填 owner/repo 就会自动找这个仓库最新的 Release，挑最合适的 Windows 包（x64 portable 优先），从镜像下载后解包进 vendor，装好直接出现在左栏。</span>
      </div>
    </div>

    <div class="set-section">
      <h3>EXTEND · 添加自己的软件</h3>
      <div class="set-row"><label>新增模块</label>
        <span class="add-btns">
          <button class="btn small ink" id="addApp">添加程序</button>
          <button class="btn small quiet" id="addWeb">添加网页</button>
        </span>
        <span class="set-hint" id="addHint">加进来的模块会出现在左侧栏，可启动、看状态、统一收尾。</span>
      </div>
      <div id="extraGrid"></div>
    </div>

    <div class="set-section">
      <h3>UPDATE · 自动更新</h3>
      <div class="set-row"><label>当前版本</label><span class="kv-inline" id="curVer">v${esc(S.app.version)}${c.update.hasUpdate && c.update.latest ? `<span class="nav-arrow" title="有新版本">↑</span> <span style="color:var(--seal)">可更新到 v${esc(c.update.latest)}</span>` : ''}</span><span></span></div>
      <div class="set-row"><label>更新来源</label>
        <span class="kv-inline">github.com/Philip1145/ARCA · Releases</span>
        <button class="btn small quiet" id="upPage">打开发布页</button>
      </div>
      <div class="set-row"><label>自动检查</label>
        <span class="toggle"><input type="checkbox" id="upAuto" ${c.update.autoCheck ? 'checked' : ''} /><span>启动时检查</span></span>
        <span></span>
      </div>
      <div class="set-row"><label>检查</label>
        <span class="add-btns">
          <button class="btn small quiet" id="upCheck">检查更新</button>
          <button class="btn small ink" id="upApply" ${c.update.hasUpdate ? '' : 'hidden'}>立即更新</button>
        </span>
        <span class="set-hint" id="upResult">${c.update.hasUpdate && c.update.latest ? '发现新版本 v' + esc(c.update.latest) + '（当前 v' + esc(S.app.version) + '）' + (c.update.notes ? ' · ' + esc(String(c.update.notes).slice(0, 80)) : '') : (c.update.lastCheck ? '上次检查：' + esc(String(c.update.lastCheck).slice(0, 19).replace('T', ' ')) : '还没检查过')}</span>
      </div>
      <div class="set-row"><label></label><span class="set-hint" style="grid-column:2/-1">更新直接来自 GitHub Releases（仓库 Philip1145/ARCA）：发现新版本时左侧「设置」旁会出现一个可更新的小箭头；点「立即更新」会下载 Release 里的 ARCA-app-x.y.z.zip，替换程序源码目录后自动重启，保留配置与已装工具。</span></div>
    </div>

    <div class="set-section">
      <h3>AUTOSTART · 随 ARCA 启动</h3>
      <div id="autoGrid"></div>
    </div>

    <div class="set-actions">
      <button class="btn quiet" id="cfgReset">恢复默认</button>
      <button class="btn ink" id="cfgSave">保存设置</button>
    </div>
  </div>`);

  wrap.appendChild(box);
  const pathGrid = box.querySelector('#pathGrid');
  for (const r of rows) {
    const bm = S.modules.find((x) => x.key === r.key && x.bundled);
    const row = el(`<div class="set-row">
      <label>${r.label}${bm ? '<i class="nav-tag built">内置</i>' : ''}</label>
      <input type="text" ${r.mono ? 'readonly' : ''} value="${esc(r.value)}" data-field="${r.key}" />
      ${r.pick ? `<button class="btn small quiet" data-pick="${r.pick}">浏览…</button>` : '<span></span>'}
    </div>`);
    pathGrid.appendChild(row);
  }

  // 已装工具的更新行：内置推荐工具 + 后加的软件（GitHub 工具显示在线更新，手动添加的只展示路径）
  const modUpGrid = box.querySelector('#modUpGrid');
  const bundledMods = S.modules.filter((m) => m.recommends && m.exists);
  const extraMods = S.modules.filter((m) => m.extra && m.kind === 'app' && m.exists);
  const modUpMods = bundledMods.concat(extraMods);
  if (!modUpMods.length) {
    modUpGrid.appendChild(el('<div class="set-empty">还没有装任何工具。回总览页点「下载」装一个，或在下面从 GitHub 添加工具，之后这里会出现它的更新入口。</div>'));
  }
  for (const m of modUpMods) {
    const ver = m.extra ? (m.version || '—') : (m.bundledVersion || '—');
    const hasRepo = !m.extra || !!m.repo;
    const actions = hasRepo
      ? `<button class="btn small ${m.modHasUpdate ? 'ink' : 'quiet'}" data-mup="${m.key}" data-mact="online">在线更新</button>
        <button class="btn small quiet" data-mup="${m.key}" data-mact="check">检查更新</button>
        <button class="btn small quiet" data-mup="${m.key}" data-mact="zip">导入更新包</button>`
      : '<span class="set-hint">手动添加，无 GitHub 更新源</span>';
    const row = el(`<div class="set-row">
      <label>${esc(m.en)}${m.extra ? '<i class="kv-tag">后加</i>' : ''}<i class="kv-tag">v${esc(ver)}</i></label>
      <span class="kv-inline">${esc(m.exe)}</span>
      <span class="add-btns">
        ${actions}
      </span>
    </div>`);
    modUpGrid.appendChild(row);
  }
  modUpGrid.querySelectorAll('[data-mup]').forEach((b) => {
    b.addEventListener('click', () => {
      if (b.dataset.mact === 'check') moduleCheck(b.dataset.mup, 'modUpMsg');
      else if (b.dataset.mact === 'online') moduleOnline(b.dataset.mup, 'modUpMsg');
      else moduleImport(b.dataset.mup, 'modUpMsg');
    });
  });

  // 一键在线更新：先查 GitHub，再把有更新的逐个下载替换
  const modUpAll = box.querySelector('#modUpAll');
  if (modUpAll) {
    modUpAll.addEventListener('click', async () => {
      modUpAll.disabled = true;
      modUpAll.textContent = '更新中…';
      upLine('正在检查 GitHub 上的最新版本…', false, 'modUpMsg');
      const todo = [];
      const targets = S.modules.filter((x) => x.exists && (x.recommends || (x.extra && x.kind === 'app' && x.repo)));
      for (const m of targets) {
        const r = await api.checkModuleUpdate(m.key);
        if (r && r.ok && r.hasUpdate) todo.push({ key: m.key, en: m.en, latest: r.latest });
      }
      if (!todo.length) {
        upLine('全部已是最新版本，没有需要下载的', false, 'modUpMsg');
        toast('全部已是最新版本');
        modUpAll.disabled = false;
        modUpAll.textContent = '一键在线更新';
        S = await api.getState();
        renderSettings();
        return;
      }
      let done = 0;
      const fails = [];
      for (let i = 0; i < todo.length; i++) {
        const it = todo[i];
        upLine(`(${i + 1}/${todo.length}) 正在从 GitHub 更新 ${it.en} 到 v${it.latest}…`, false, 'modUpMsg');
        const r = await api.applyModuleUpdate(it.key, '');
        if (r && r.ok) done++;
        else fails.push(it.en + '：' + ((r && r.error) || '未知错误'));
      }
      S = await api.getState();
      renderSettings();
      if (fails.length) {
        upLine(`完成 ${done} 个，失败 ${fails.length} 个 · ${fails.join(' · ')}`, true, 'modUpMsg');
        toast('部分更新失败：' + fails.join('；'), true);
      } else {
        upLine(`已从 GitHub 更新 ${done} 个工具`, false, 'modUpMsg');
        toast('已更新 ' + done + ' 个工具');
      }
    });
  }

  // 自定义模块清单
  const extraGrid = box.querySelector('#extraGrid');
  if (!extras.length) {
    extraGrid.appendChild(el('<div class="set-empty">还没有添加任何模块。点上面的「添加程序」或「添加网页」试试。</div>'));
  }
  for (const x of extras) {
    const row = el(`<div class="set-row extra-row">
      <label>${x.type === 'web' ? '网页' : '程序'} · ${esc(x.name)}</label>
      <span class="kv-inline mono">${esc(x.type === 'web' ? (c.web[x.key] || '') : (c.apps[x.key] || ''))}</span>
      <button class="btn small quiet danger" data-del="${x.key}">移除</button>
    </div>`);
    extraGrid.appendChild(row);
  }
  extraGrid.querySelectorAll('[data-del]').forEach((b) => {
    b.addEventListener('click', async () => {
      const r = await api.removeModule(b.dataset.del);
      if (r.ok) { toast('已移除'); S = await api.getState(); renderSettings(); }
      else toast(r.error || '移除失败', true);
    });
  });

  // 收起的推荐工具：有收起项时才显示恢复区
  const hiddenGrid = box.querySelector('#hiddenGrid');
  if (hiddenGrid && hiddenList.length) {
    const row = el(`<div class="set-row">
      <label>已收起 ${hiddenList.length} 个</label>
      <span class="add-btns">${hiddenList.map((h) => `<button class="btn small quiet" data-restore="${h.key}">恢复 ${esc(h.title)}</button>`).join('')}<button class="btn small ink" data-restore="__all">全部恢复</button></span>
      <span class="set-hint">恢复后立刻回到左侧列表，不会重新下载。</span>
    </div>`);
    hiddenGrid.appendChild(row);
    hiddenGrid.querySelectorAll('[data-restore]').forEach((b) => {
      b.addEventListener('click', async () => {
        const key = b.dataset.restore === '__all' ? '' : b.dataset.restore;
        const r = await api.restoreModule(key);
        if (r && r.ok) {
          toast(key ? '已恢复到左侧列表' : '推荐工具已全部恢复');
          S = await api.getState();
          renderNav();
          renderSettings();
        } else toast((r && r.error) || '恢复失败', true);
      });
    });
  }

  const autoGrid = box.querySelector('#autoGrid');
  const labels = { video: '影视服务', music: 'Folia', files: 'Filee', speed: 'OpenSpeedy', tune: 'Pavise' };
  const autoKeys = Object.keys(labels).concat(extras.map((x) => x.key));
  for (const k of autoKeys) {
    const label = labels[k] || (extras.find((x) => x.key === k) || {}).name || k;
    autoGrid.appendChild(el(`<div class="set-row">
      <label>${esc(label)}</label>
      <span class="toggle"><input type="checkbox" data-auto="${k}" ${c.autoStart[k] ? 'checked' : ''} /><span>AUTO START</span></span>
      <span></span>
    </div>`));
  }

  pathGrid.querySelectorAll('[data-pick]').forEach((b) => {
    b.addEventListener('click', async () => {
      const r = await api.pickExe(b.dataset.pick);
      if (r.ok) { toast('路径已更新'); S = await api.getState(); renderSettings(); }
    });
  });

  const ghInput = box.querySelector('#ghInput');
  const ghLine = box.querySelector('#ghLine');
  const ghAdd = box.querySelector('#ghAdd');
  ghAdd.addEventListener('click', async () => {
    const text = ghInput.value.trim();
    if (!text) { ghInput.focus(); return; }
    ghAdd.disabled = true;
    ghAdd.textContent = '下载中…';
    ghLine.textContent = '正在解析仓库并挑选资产…';
    const r = await api.addFromGithub(text);
    ghAdd.disabled = false;
    ghAdd.textContent = '下载并装进 ARCA';
    if (!r.ok) {
      ghLine.textContent = '安装失败：' + (r.error || '未知错误');
      toast('GitHub 安装失败：' + (r.error || '未知错误'), true);
      return;
    }
    ghLine.textContent = '已装好 ' + r.name + (r.version ? ' v' + r.version : '') + ' · ' + r.exe;
    toast(r.name + ' 已装进 ARCA');
    ghInput.value = '';
    S = await api.getState();
    renderNav();
    renderSettings();
  });
  box.querySelector('#addApp').addEventListener('click', () => addAppFlow());
  box.querySelector('#addWeb').addEventListener('click', () => addWebFlow());

  box.querySelector('#cfgSave').addEventListener('click', async () => {
    const patch = { video: {}, apps: {}, autoStart: {}, update: {} };
    pathGrid.querySelectorAll('[data-field]').forEach((inp) => {
      const f = inp.dataset.field;
      if (f === 'node') patch.video.node = inp.value.trim();
      else if (f === 'video') {
        const dir = inp.value.trim();
        patch.video.dir = dir;
        patch.video.cwd = dir + '\\app';
        patch.video.script = dir + '\\app\\server.js';
      } else patch.apps[f] = inp.value.trim();
    });
    patch.video.host = box.querySelector('#vHost').value.trim() || '127.0.0.1';
    patch.video.port = parseInt(box.querySelector('#vPort').value, 10) || 8080;
    patch.video.password = box.querySelector('#vPass').value.trim() || 'libretv';
    const upFeedEl = box.querySelector('#upFeed');
    if (upFeedEl) patch.update.feed = upFeedEl.value.trim();
    patch.update.autoCheck = box.querySelector('#upAuto').checked;
    patch.lang = box.querySelector('#langSel').value;
    autoGrid.querySelectorAll('[data-auto]').forEach((i) => { patch.autoStart[i.dataset.auto] = i.checked; });
    const r = await api.saveConfig(patch);
    if (r.ok && window.ArcaI18n) window.ArcaI18n.setLang(patch.lang);
    toast(r.ok ? '设置已保存' : '保存失败', !r.ok);
    S = await api.getState();
    go('__settings', true);
  });

  const btnNet = box.querySelector('#netProbe');
  if (btnNet) {
    btnNet.addEventListener('click', async () => {
      const best = box.querySelector('#netBest');
      const detail = box.querySelector('#netDetail');
      btnNet.disabled = true;
      if (detail) detail.textContent = '正在测速…';
      let r = null;
      try { r = await api.netProbe(); } catch (e) { r = null; }
      btnNet.disabled = false;
      if (r && r.results) {
        if (best) best.textContent = (r.best || '直连') + ' · ' + (r.bestKbps || 0) + ' KB/s';
        if (detail) detail.textContent = r.results.map((x) => x.label + ' ' + (x.ok ? x.kbps + ' KB/s' : '失败')).join(' · ');
      } else if (detail) detail.textContent = '测速失败，继续用直连';
      S = await api.getState();
    });
  }

  box.querySelector('#cfgReset').addEventListener('click', async () => {
    const V = S.app.runtime + '\\vendor';
    const patch = {
      video: {
        dir: V + '\\libretv',
        node: V + '\\libretv\\runtime\\node\\node.exe',
        script: V + '\\libretv\\app\\server.js',
        cwd: V + '\\libretv\\app',
        port: 8080, host: '127.0.0.1', password: 'libretv'
      },
      apps: {
        music: V + '\\folia\\Folia.exe',
        files: V + '\\filee\\Filee.exe',
        speed: V + '\\openspeedy\\openspeedy.exe',
        tune: V + '\\pavise\\Pavise.exe'
      },
      appUseBundled: { music: true, files: true, speed: true, tune: true },
      autoStart: { video: false, music: false, files: false, speed: false, tune: false }
    };
    await api.saveConfig(patch);
    toast('已恢复为内置副本');
    S = await api.getState();
    renderSettings();
  });

  // 更新
  const upResult = box.querySelector('#upResult');
  const upApply = box.querySelector('#upApply');
  const upPage = box.querySelector('#upPage');
  if (upPage) upPage.addEventListener('click', () => api.openLink('https://github.com/Philip1145/ARCA/releases'));
  box.querySelector('#upCheck').addEventListener('click', async () => {
    upResult.textContent = '正在检查 GitHub 上的最新版本…';
    upApply.hidden = true;
    const r = await api.checkUpdate();
    if (!r.ok) { upResult.textContent = '检查失败：' + (r.error || '未知错误'); toast('检查失败：' + (r.error || '未知错误'), true); return; }
    S = await api.getState();
    renderNav();
    if (r.hasUpdate) {
      upResult.textContent = `发现新版本 v${r.latest}（当前 v${r.current}）${r.notes ? ' · ' + r.notes : ''}，点「立即更新」自动下载并重启`;
      upApply.hidden = false;
      toast('发现新版本 v' + r.latest + '，左侧「设置」旁已标出可更新');
    } else {
      upResult.textContent = `已是最新版本 v${r.current}`;
      toast('ARCA 已是最新版本');
    }
  });
  upApply.addEventListener('click', async () => {
    upApply.disabled = true;
    upApply.textContent = '更新中…';
    const r = await api.applyUpdate();
    upApply.disabled = false;
    upApply.textContent = '立即更新';
    if (!r.ok) { upResult.textContent = '更新失败：' + r.error; toast('更新失败：' + r.error, true); return; }
    upResult.textContent = '已更新到 ' + r.version + '，正在重启…';
  });
}

/* ---------- 添加模块流程 ---------- */
async function addAppFlow () {
  const picked = await api.pickAnyExe();
  if (!picked.ok) return;
  const exe = picked.path;
  const base = exe.split('\\').pop().replace(/\.exe$/i, '');
  const mask = openModal('添加程序模块', `
    <div class="form-row"><label>名称</label><input type="text" id="mName" value="${esc(base)}" /></div>
    <div class="form-row"><label>英文代号</label><input type="text" id="mEn" value="${esc(base)}" placeholder="侧栏显示的名字" /></div>
    <div class="form-row"><label>说明</label><input type="text" id="mDesc" placeholder="一句话描述（可不填）" /></div>
    <div class="form-row"><label>路径</label><input type="text" id="mExe" value="${esc(exe)}" readonly /></div>
    <div class="form-row"><label>权限</label><span class="toggle"><input type="checkbox" id="mAdmin" /><span>需要管理员运行</span></span></div>
  `, '添加');
  mask.querySelector('#modalOk').onclick = async () => {
    const payload = {
      type: 'app',
      name: mask.querySelector('#mName').value.trim(),
      en: mask.querySelector('#mEn').value.trim(),
      desc: mask.querySelector('#mDesc').value.trim(),
      exe: exe,
      elevate: mask.querySelector('#mAdmin').checked
    };
    const r = await api.addModule(payload);
    if (!r.ok) { toast(r.error, true); return; }
    closeModal();
    toast('已加入 ARCA');
    S = await api.getState();
    renderSettings();
  };
}

function addWebFlow () {
  const mask = openModal('添加网页模块', `
    <div class="form-row"><label>名称</label><input type="text" id="wName" placeholder="例如：公司后台" /></div>
    <div class="form-row"><label>英文代号</label><input type="text" id="wEn" placeholder="侧栏显示的名字，可留空" /></div>
    <div class="form-row"><label>网址</label><input type="text" id="wUrl" placeholder="https://…" /></div>
    <div class="form-row"><label>说明</label><input type="text" id="wDesc" placeholder="一句话描述（可不填）" /></div>
  `, '添加');
  mask.querySelector('#modalOk').onclick = async () => {
    const payload = {
      type: 'web',
      name: mask.querySelector('#wName').value.trim(),
      en: mask.querySelector('#wEn').value.trim(),
      url: mask.querySelector('#wUrl').value.trim(),
      desc: mask.querySelector('#wDesc').value.trim()
    };
    const r = await api.addModule(payload);
    if (!r.ok) { toast(r.error, true); return; }
    closeModal();
    toast('已加入 ARCA');
    S = await api.getState();
    renderSettings();
  };
}

async function removeModule (key) {
  const m = mod(key);
  const r = await api.removeModule(key);
  if (!r.ok) { toast(r.error || '移除失败', true); return; }
  toast('已从 ARCA 移除 ' + (m ? m.en : ''));
  S = await api.getState();
  go('__home');
}

/* ---------- 内置模块更新 ---------- */
function upLine (msg, isErr, id = 'modUpLine') {
  const n = document.getElementById(id);
  if (!n) { if (isErr) toast(msg, true); return; }
  n.textContent = msg;
  n.classList.toggle('err', !!isErr);
}

function fmtBytes (b) {
  if (!b || b <= 0) return '0 KB';
  if (b >= 1073741824) return (b / 1073741824).toFixed(2) + ' GB';
  if (b >= 1048576) return (b / 1048576).toFixed(1) + ' MB';
  return Math.round(b / 1024) + ' KB';
}

function paintProgress (wrapId, barId, s) {
  const wrap = document.getElementById(wrapId);
  const bar = document.getElementById(barId);
  if (!wrap || !bar) return;
  if (!s) {
    wrap.classList.remove('on');
    bar.style.width = '0%';
    return;
  }
  wrap.classList.add('on');
  let pct = 0;
  let label = '准备中…';
  if (s.phase === 'download') {
    pct = s.total ? Math.max(2, Math.min(99, Math.round((s.received / s.total) * 100))) : 4;
    label = s.total
      ? `下载 ${pct}% · ${fmtBytes(s.received)} / ${fmtBytes(s.total)}`
      : `下载中 · ${fmtBytes(s.received)}`;
    if (s.mirror) label += ' · 镜像';
  } else if (s.phase === 'extract') {
    pct = 99;
    label = '解包 / 安装中…';
  } else if (s.phase === 'install') {
    pct = 99;
    label = '静默安装中…';
  } else if (s.phase === 'apply') {
    pct = 99;
    label = '替换内置副本…';
  } else if (s.phase === 'done') {
    pct = 100;
    label = '完成';
  }
  bar.style.width = pct + '%';
  const t = wrap.querySelector('.up-progress-text');
  if (t) t.textContent = label;
  if (s.phase === 'done') {
    setTimeout(() => paintProgress(wrapId, barId, null), 1600);
  }
}

function onModStatus (s) {
  if (!s) return;
  paintProgress('modUpProg', 'modUpBar', s);
  if (current && current.type === 'module' && current.key === s.key) {
    paintProgress('modUpProg2', 'modUpBar2', s);
  }
}

async function moduleCheck (key, target) {
  const m = mod(key);
  upLine('正在检查更新…', false, target);
  const r = await api.checkModuleUpdate(key);
  if (!r.ok) { upLine('检查失败：' + (r.error || '未知错误'), true, target); return; }
  if (r.hasUpdate) {
    upLine(`发现新版本 v${r.latest}（当前 v${r.current}）${r.notes ? ' · ' + r.notes : ''}`, false, target);
    toast(m.en + ' 有新版本 v' + r.latest);
  } else {
    upLine(`已是最新版本 v${r.current}`, false, target);
    toast(m.en + ' 已是最新版本');
  }
}

async function moduleImport (key, target) {
  const m = mod(key);
  const p = await api.pickUpdateZip(key);
  if (!p.ok) return;
  upLine('正在导入更新包并替换本地副本…', false, target);
  toast('正在更新 ' + m.en);
  const r = await api.applyModuleUpdate(key, p.path);
  if (!r.ok) {
    paintProgress('modUpProg', 'modUpBar', null);
    paintProgress('modUpProg2', 'modUpBar2', null);
    upLine('更新失败：' + (r.error || '未知错误'), true, target);
    toast('更新失败：' + r.error, true);
    return;
  }
  upLine(`已更新到 v${r.version}${r.backup ? '，旧版本备份在 ' + r.backup : ''}`, false, target);
  toast(m.en + ' 已更新到 v' + r.version);
  S = await api.getState();
  renderNav();
  if (current.type === 'module') renderModule(key);
  else if (current.type === 'settings') renderSettings();
  else if (current.type === 'picks') { renderNav(); paintPicks(); }
}

async function moduleOnline (key, target) {
  const m = mod(key);
  upLine('正在从 GitHub 下载最新版并替换本地副本…', false, target);
  toast('正在从 GitHub 更新 ' + m.en);
  const wrapId = target === 'modUpMsg' ? 'modUpProg' : 'modUpProg2';
  setTimeout(() => {
    const w = document.getElementById(wrapId);
    if (w) w.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, 300);
  const r = await api.applyModuleUpdate(key, '');
  if (!r.ok) {
    paintProgress('modUpProg', 'modUpBar', null);
    paintProgress('modUpProg2', 'modUpBar2', null);
    upLine('在线更新失败：' + (r.error || '未知错误'), true, target);
    toast('在线更新失败：' + r.error, true);
    return;
  }
  upLine(`已从 GitHub 更新到 v${r.version}`, false, target);
  toast(m.en + ' 已更新到 v' + r.version);
  S = await api.getState();
  renderNav();
  if (current.type === 'module') renderModule(key);
  else if (current.type === 'settings') renderSettings();
  else if (current.type === 'picks') { renderNav(); paintPicks(); }
}

async function uninstallModule (key) {
  const m = mod(key);
  const r = await api.uninstall(key);
  if (!r.ok) { toast('卸载失败：' + (r.error || '未知错误'), true); return; }
  toast(m ? m.en + ' 已卸载' : '已卸载');
  S = await api.getState();
  renderNav();
  if (current.type === 'module') renderModule(key);
  else if (current.type === 'home') renderHome();
  else if (current.type === 'settings') renderSettings();
  else if (current.type === 'picks') { renderNav(); paintPicks(); }
}

/* ---------- 动作 ---------- */
async function locateModule (key) {
  const r = await api.pickExe(key);
  if (!r.ok) return;
  toast('路径已更新');
  S = await api.getState();
  renderNav();
  if (current.type === 'module') renderModule(key);
  else if (current.type === 'home') renderHome();
}

async function launchModule (key) {
  const m = mod(key);
  if (!m) return;
  if (m.kind === 'server') { current = { type: 'video', key: 'video' }; renderNav(); return openVideo(); }
  if (m.kind === 'web') { enterModule(key); return; }
  const r = await api.launch(key);
  if (!r.ok) toast(r.error, true);
  else toast('已启动 ' + m.en);
  setTimeout(refresh, 900);
}
async function launchAdmin (key) {
  const r = await api.launchAdmin(key);
  if (!r.ok) toast(r.error, true);
  else toast('已请求管理员启动 ' + mod(key).en + '，请在系统弹窗里允许');
  setTimeout(refresh, 1500);
}
async function stopModule (key) {
  const m = mod(key);
  await api.stop(key);
  toast(key === 'video' ? '影视服务已停止' : (m ? m.en + ' 已结束' : '已结束'));
  refresh();
}
function enterModule (key) {
  const m = mod(key);
  if (!m) return;
  if (m.kind === 'server') { go('video'); return; }
  if (m.kind === 'web') { go(key); return; }
  api.focusModule(key);
  toast('已把 ' + m.en + ' 切到前台');
  go(key);
}
async function startAll () {
  const names = [];
  for (const m of S.modules) {
    if (m.kind === 'web') continue;
    if (m.status === 'stopped') {
      const r = await api.launch(m.key);
      if (r.ok) names.push(m.en);
    }
  }
  toast(names.length ? '已拉起 ' + names.join('、') : '能启动的都已经在运行了');
  refresh();
}
async function stopAll () {
  for (const m of S.modules) {
    if (m.status !== 'stopped' && m.kind !== 'web' && m.status !== 'missing') await api.stop(m.key);
  }
  detachWebview();
  toast('全部已停止');
  refresh();
}

async function refresh () {
  S = await api.getState();
  renderNav();
  if (current.type === 'home') renderHome();
  else if (current.type === 'module') renderModule(current.key);
  else if (current.type === 'video') {
    document.getElementById('pageDynamic').innerHTML = '';
    document.getElementById('pageVideo').hidden = false;
    if (S.video.running) attachWebview();
  }
}

function go (key, keepScroll) {
  if (key === '__home') current = { type: 'home', key: null };
  else if (key === '__settings') current = { type: 'settings', key: null };
  else if (key === '__picks') current = { type: 'picks', key: null };
  else {
    const m = mod(key);
    if (m && m.kind === 'server') current = { type: 'video', key: 'video' };
    else if (m && m.kind === 'web') current = { type: 'web', key };
    else current = { type: 'module', key };
  }

  const dyn = document.getElementById('pageDynamic');
  document.getElementById('pageVideo').hidden = (current.type !== 'video');
  document.getElementById('pageWeb').hidden = (current.type !== 'web');

  if (current.type === 'home') renderHome();
  else if (current.type === 'settings') renderSettings();
  else if (current.type === 'picks') { renderRecommend(); loadPicks(); }
  else if (current.type === 'module') renderModule(key);
  else if (current.type === 'web') openWebPage(key);
  else openVideo();

  renderNav();
  if (!keepScroll) dyn.scrollTop = 0;
}

/* ---------- 推荐：每日 GitHub 高星 ---------- */
let picksPage = 0;
let picksData = null;
let picksMode = 'daily';
let picksQuery = '';
let picksSearch = null;
let picksBusy = false;
let picksTrans = null;
let picksTranslated = false;

function fmtStars (n) {
  const v = Number(n || 0);
  if (v >= 10000) return (v / 1000).toFixed(0) + 'k';
  if (v >= 1000) return (v / 1000).toFixed(1) + 'k';
  return String(v);
}

function installedRepo (repo) {
  return S.modules.some((m) => m.repo && String(m.repo).toLowerCase().indexOf(String(repo).toLowerCase()) >= 0);
}

function renderRecommend () {
  const wrap = document.getElementById('pageDynamic');
  wrap.innerHTML = '';
  paintDecor();
  const box = el('<div class="picks"></div>');
  wrap.appendChild(box);
  paintPicks();
}

function paintPicks () {
  const box = document.querySelector('#pageDynamic .picks');
  if (!box) return;
  const d = new Date();
  const dayTxt = String(d.getMonth() + 1).padStart(2, '0') + '.' + String(d.getDate()).padStart(2, '0');
  const dailySrc = picksData && picksData.source === 'offline' ? '离线清单 · 星数为约值' : 'GITHUB SEARCH API · 实时星数';
  const items = picksMode === 'search'
    ? ((picksSearch && picksSearch.items) || [])
    : ((picksData && picksData.items) || []);
  const title = picksMode === 'search' ? '搜索<br><em>结果</em>' : '今日<br><em>高星</em>';
  const netBest = (S.net && S.net.best) ? S.net.best + ' · ' + S.net.bestKbps + ' KB/s' : '线路未测';
  const metaLeft = picksMode === 'search'
    ? ('搜索 “' + esc(picksQuery) + '”' + (picksSearch && picksSearch.total ? ' · 共 ' + picksSearch.total + ' 个' : ''))
    : esc(dailySrc);
  const errLine = picksMode === 'search'
    ? ((picksSearch && picksSearch.error) ? '搜索提示：' + esc(picksSearch.error) : '按星数排序，命中 Windows 的排前面')
    : ((picksData && picksData.error) ? '接口提示：' + esc(picksData.error) : '每日 0 点后自动换新');

  box.innerHTML = `
    <div class="picks-head">
      <div class="hero-decor" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></div>
      <div class="picks-main">
        <div class="eyebrow">PICKS — DAILY FROM GITHUB</div>
        <h1>${title}</h1>
        <p class="picks-sub">每天从 GitHub 换一批高星 Windows 工具，也能直接搜整个 GitHub。看到顺手的点一下就能装进 ARCA：下载走测速后最快的镜像，自动解包、落到 vendor，装完直接出现在左侧栏。</p>
      </div>
      <div class="picks-side">
        <div class="picks-day"><b>${dayTxt}</b><span>${(picksData && picksData.day) || ''}</span></div>
        ${picksMode === 'daily' ? '<button class="btn small ink" id="pickRefresh">换一换</button>' : '<button class="btn small quiet" id="pickBack">回到今日推荐</button>'}
      </div>
    </div>
    <div class="picks-searchbar">
      <input type="text" id="pickKw" value="${esc(picksQuery)}" placeholder="搜 GitHub：pdf / ffmpeg / markdown / 截图…" />
      <button class="btn small ink" id="pickGo">搜索</button>
      <button class="btn small quiet" id="pickTr">${picksTranslated ? '显示原文' : '译成本机语言'}</button>
      <span class="picks-net">线路 ${esc(netBest)}</span>
    </div>
    <div class="picks-meta"><span>${metaLeft}</span><span>${items.length} 个候选</span><span>${errLine}</span></div>
    <div class="picks-list">${items.length ? items.map(pickRow).join('') : (picksBusy ? '<div class="picks-loading">正在向 GitHub 取清单…</div>' : `<div class="picks-loading">${picksMode === 'search' ? '没有匹配的仓库，换个关键词试试' : '正在向 GitHub 取今日清单…'}</div>`)}</div>
    <div class="picks-foot">星数为抓取时的快照；能不能直接跑取决于上游有没有 Windows 便携包，装不下时 ARCA 会说明原因。翻译只处理简介，产品名保持原样。</div>`;

  const btn = box.querySelector('#pickRefresh');
  if (btn) btn.addEventListener('click', refreshPicks);
  const back = box.querySelector('#pickBack');
  if (back) back.addEventListener('click', () => { picksMode = 'daily'; picksQuery = ''; picksSearch = null; paintPicks(); });
  const go = box.querySelector('#pickGo');
  const kw = box.querySelector('#pickKw');
  if (go) go.addEventListener('click', () => doPickSearch(kw ? kw.value : ''));
  if (kw) kw.addEventListener('keydown', (e) => { if (e.key === 'Enter') doPickSearch(kw.value); });
  const tr = box.querySelector('#pickTr');
  if (tr) tr.addEventListener('click', () => togglePickTranslate(tr));
  box.querySelectorAll('[data-install]').forEach((b) => {
    b.addEventListener('click', (ev) => { ev.stopPropagation(); installPick(b.dataset.install, b); });
  });
  box.querySelectorAll('[data-open]').forEach((b) => {
    b.addEventListener('click', (ev) => { ev.stopPropagation(); api.openLink(b.dataset.open); });
  });
}

async function doPickSearch (kw) {
  const q = String(kw || '').trim();
  if (!q) { toast('先输入要搜的关键词', true); return; }
  picksMode = 'search';
  picksQuery = q;
  picksBusy = true;
  picksSearch = null;
  picksTrans = null;
  picksTranslated = false;
  paintPicks();
  const r = await api.pickSearch(q);
  picksBusy = false;
  if (!r || !r.ok) {
    picksSearch = { items: [], error: (r && r.error) || '搜索失败' };
    paintPicks();
    toast((r && r.error) || '搜索失败', true);
    return;
  }
  picksSearch = r;
  paintPicks();
}

async function togglePickTranslate (btn) {
  if (picksTranslated) { picksTranslated = false; paintPicks(); return; }
  const items = picksMode === 'search' ? ((picksSearch && picksSearch.items) || []) : ((picksData && picksData.items) || []);
  if (!items.length) return;
  if (btn) { btn.disabled = true; btn.textContent = '翻译中…'; }
  const r = await api.pickTranslate(items.map((it) => ({ repo: it.repo, desc: it.desc })));
  if (!r || !r.ok) {
    toast((r && r.error) || '翻译没成功，可在设置里配置 AI 接口', true);
    paintPicks();
    return;
  }
  const keys = Object.keys(r.map || {});
  if (!keys.length) {
    toast('没有需要翻译的条目，或翻译服务暂时不可用', true);
    paintPicks();
    return;
  }
  picksTrans = r.map;
  picksTranslated = true;
  paintPicks();
  toast('已翻译 ' + keys.length + ' 条简介');
}

function slugOfRepo (repo) {
  const n = String(repo || '').split('/')[1] || '';
  return n.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'tool';
}

function pickRow (it, i) {
  const done = installedRepo(it.repo);
  const desc = (picksTrans && picksTrans[it.repo]) || it.desc;
  return `<div class="pick-row">
    <div class="pick-num">${pad(i + 1)}</div>
    <div class="pick-star"><b>${fmtStars(it.stars)}</b><span>STARS</span></div>
    <div class="pick-main">
      <div class="pick-name">${esc(it.name)}${it.lang ? `<i class="pick-lang">${esc(it.lang)}</i>` : ''}</div>
      <div class="pick-repo">${esc(it.repo)}${it.updated ? ' · 更新于 ' + esc(it.updated) : ''}</div>
      <div class="pick-desc">${esc(desc)}${(picksTrans && picksTrans[it.repo]) ? '<i class="pick-trans">译</i>' : ''}</div>
    </div>
    <div class="pick-acts">
      ${done
        ? '<button class="btn small quiet" disabled>已装入</button>'
        : `<button class="btn small ink" data-install="${esc(it.repo)}" data-key="gh-${slugOfRepo(it.repo)}">装进 ARCA</button>`}
      <button class="btn small quiet" data-open="${esc(it.url)}">仓库</button>
    </div>
  </div>`;
}

async function refreshPicks () {
  picksPage += 1;
  picksData = null;
  picksMode = 'daily';
  picksSearch = null;
  picksTrans = null;
  picksTranslated = false;
  paintPicks();
  picksData = await api.picks({ page: picksPage, force: true });
  paintPicks();
}

async function loadPicks () {
  if (picksMode === 'daily' && picksData) { paintPicks(); return; }
  if (picksMode === 'daily') {
    picksData = await api.picks({ page: picksPage });
    paintPicks();
  }
}

async function installPick (repo, btn) {
  if (btn) { btn.disabled = true; btn.textContent = '下载中…'; }
  toast('开始从 ' + repo + ' 拉包');
  let r = null;
  try {
    r = await api.pickInstall(repo);
  } catch (e) {
    r = { ok: false, error: (e && e.message) || '安装通道出错' };
  }
  if (!r || !r.ok) {
    toast('没装成：' + ((r && r.error) || '未知错误'), true);
    if (btn) { btn.disabled = false; btn.textContent = '装进 ARCA'; }
    return;
  }
  toast((r.name || repo) + ' 已装进 ARCA');
  S = await api.getState();
  renderNav();
  paintPicks();
}

/* ---------- 窗口控制 ---------- */
document.getElementById('btnMin').addEventListener('click', () => api.minimize());
document.getElementById('btnMax').addEventListener('click', () => api.toggleMaximize());
document.getElementById('btnClose').addEventListener('click', () => api.close());
document.getElementById('modalCancel').addEventListener('click', closeModal);
document.getElementById('modalMask').addEventListener('click', (e) => {
  if (e.target.id === 'modalMask') closeModal();
});

/* ---------- 启动 ---------- */
window.__selftest = { go, openVideo, startAll, launchModule, refresh, openWebPage };

(async function init () {
  S = await api.getState();
  hiddenSig = (S.hidden || []).map((h) => h.key).join(',');
  if (window.ArcaI18n) { window.ArcaI18n.setLang(S.lang); window.ArcaI18n.start(); }
  buildVideoPage();
  renderNav();
  renderHome();
  api.onState((st) => {
    S = st;
    const sig = (S.hidden || []).map((h) => h.key).join(',');
    const sigChanged = sig !== hiddenSig;
    hiddenSig = sig;
    if (current.type === 'settings') {
      renderNav();
      if (sigChanged) renderSettings();
      return;
    }
    if (current.type === 'video') {
      renderNav();
      if (S.video.running && !videoWebview) attachWebview();
      return;
    }
    if (current.type === 'web') { renderNav(); return; }
    if (!videoLoading) {
      renderNav();
      if (current.type === 'home') renderHome();
      else if (current.type === 'module') renderModule(current.key);
    }
  });
  api.onUpdateAvailable((r) => {
    if (r && r.ok && r.hasUpdate) {
      toast('发现新版本 v' + r.latest + '，左侧「设置」旁已出现可更新箭头');
      if (S && S.app) { S.app.updateHasUpdate = true; S.app.updateLatest = r.latest; }
      renderNav();
      if (current.type === 'settings') renderSettings();
    }
  });
  api.onUpdateStatus((s) => {
    if (!s) return;
    const map = { download: '正在下载更新…', extract: '正在解压…', apply: '正在替换文件…', done: '更新完成，即将重启' };
    if (map[s.phase]) toast(map[s.phase]);
  });
  if (api.onModuleUpdateStatus) api.onModuleUpdateStatus((s) => onModStatus(s));
  if (api.onInstallStatus) {
    api.onInstallStatus((s) => {
      if (!s || !s.key) return;
      paintRowProg(s.key, s);
      if (String(s.key).indexOf('gh-') === 0) {
        const b = document.querySelector(`[data-key="${s.key}"]`);
        if (b && s.running) {
          b.textContent = s.pct ? '下载 ' + Math.round(s.pct) + '%' : '下载中…';
        } else if (b && s.phase === 'done') {
          b.textContent = '已装入';
          b.disabled = true;
        }
      }
      if (current.type === 'module' && current.key === s.key) {
        const p = document.getElementById('instProg');
        const b = document.getElementById('instBar');
        const t = document.getElementById('instText');
        if (p && b && s.running) {
          p.classList.add('on');
          b.style.width = Math.max(2, Math.min(100, s.pct || 0)) + '%';
          if (t) t.textContent = s.line || '';
        } else if (p && (s.phase === 'done' || s.phase === 'error')) {
          b.style.width = '100%';
          if (t) t.textContent = s.line || '';
          setTimeout(() => p.classList.remove('on'), 2200);
        }
      }
    });
  }
})().catch((e) => {
  toast('启动失败：' + e.message, true);
});
