/* ARCA 界面语言层：中文为原文，英文按「整段文本精确匹配」替换。
   只翻完整的标签/按钮/段落，避免把中文句子里的单字硬替换成半英半中。
   新渲染出来的节点由 MutationObserver 自动补译，切回中文时还原原文。 */
(function () {
  'use strict'

  const D = {
    /* 壳 / 通用 */
    '正在读取状态…': 'Reading state…',
    '最小化': 'Minimize', '最大化': 'Maximize', '退出': 'Close', '收起': 'Collapse',
    '思索': 'Ponder',
    '长按 G 使用思索': 'Hold G for Ponder', '长按 G 唤出思索': 'Hold G to open Ponder',
    '决策轨迹与 AI 辅助': 'Decision trace & AI assist',
    '总览': 'Overview', '推荐': 'Picks', '设置': 'Settings', '安装': 'Install',
    '作者推荐': 'Author pick', '每日刷新': 'Daily refresh', 'PICKS · 每日刷新': 'PICKS · DAILY REFRESH',
    '今日': 'Today', '高星': 'TOP STARS', '搜索': 'Search', '结果': 'Results',
    '换一换': 'Shuffle', '回到今日推荐': 'Back to today',
    '每日 0 点后自动换新': 'Refreshes after midnight',
    '每天从 GitHub 换一批高星 Windows 工具，也能直接搜整个 GitHub。看到顺手的点一下就能装进 ARCA：下载走测速后最快的镜像，自动解包、落到 vendor，装完直接出现在左侧栏。':
      'A fresh batch of high-star Windows tools from GitHub every day — or search all of GitHub directly. Spot something useful and install it into ARCA in one click: the download uses the fastest mirror after the speed test, unpacks automatically into vendor and shows up in the sidebar.',
    '星数为抓取时的快照；能不能直接跑取决于上游有没有 Windows 便携包，装不下时 ARCA 会说明原因。翻译只处理简介，产品名保持原样。':
      'Star counts are a snapshot at fetch time. Whether a tool runs directly depends on whether upstream ships a Windows portable build; ARCA explains when it cannot install one. Translation only covers descriptions — product names stay as-is.',
    '按星数排序，命中 Windows 的排前面': 'Sorted by stars, with Windows hits first',
    '共': 'of',
    '离线清单 · 星数为约值': 'Offline list · approximate stars',
    'GITHUB SEARCH API · 实时星数': 'GITHUB SEARCH API · live stars',
    '正在向 GitHub 取今日清单…': 'Fetching today’s list from GitHub…',
    '没有匹配的仓库，换个关键词试试': 'No repo matched — try another keyword',
    '译成本机语言': 'Translate to my language', '显示原文': 'Show original',
    '翻译中…': 'Translating…', '翻译没成功，可在设置里配置 AI 接口': 'Translation failed — configure an AI endpoint in Settings',
    '先输入要搜的关键词': 'Type a keyword first',
    '搜索失败': 'Search failed',
    '线路未测': 'Route untested',
    '仓库': 'Repo', '已装入': 'Installed', '装进 ARCA': 'Install into ARCA',
    '下载中…': 'Downloading…', '开始下载 ': 'Downloading ',
    /* 首页 */
    'ALL': 'ALL',
    'ARCA 本身只是个空壳。五个推荐工具刚装好时都还是“未安装”状态，点一下「下载」才会从 GitHub 镜像拉包，自动解包、放到程序目录里，顺手把 Node 和 VC++ 运行库补齐。也可以用设置页的 GitHub 入口，把自己想要的仓库装进来。':
      'ARCA is just a shell. Right after installation the five recommended tools are “Not installed” — clicking Download pulls the package from a GitHub mirror, unpacks it into the program folder and provisions Node and the VC++ runtime. You can also add any GitHub repo you like from the GitHub section in Settings.',
    '全部启动': 'Start all', '全部停止': 'Stop all',
    'NO.': 'NO.', '器件': 'ITEM', '说明': 'DESCRIPTION', '状态': 'STATUS',
    '指定路径': 'Set path', '打开网页': 'Open page', '前台显示': 'Show window',
    '进入播放': 'Play', '启动服务': 'Start service', '启动': 'Start', '停止': 'Stop',
    '影视聚合': 'Media hub', '沉浸歌词': 'Immersive lyrics', '文件总管': 'File hub',
    '变速引擎': 'Speed engine', '性能调度': 'Performance tuner',
    '影视聚合': 'Media hub', '沉浸歌词': 'Immersive lyrics', '文件总管': 'File hub',
    '本地影视聚合站：内置片源检索与播放页，装好后在窗口里直接看，不依赖外部浏览器':
      'Local media hub: built-in source search and player; watch right in the window without an external browser',
    '全屏沉浸式歌词播放器，AI 生成配色主题，本地曲库与在线曲库随旋律流动':
      'Full-screen immersive lyric player with AI-generated colour themes; local and online libraries flow with the music',
    '多格式文件管理与预览：PDF、Office、CAD、图片、压缩包，一次装好直接用':
      'Multi-format file manager and previewer: PDF, Office, CAD, images and archives, ready after install',
    '给指定程序做变速与时间缩放，游戏慢放快进都靠它，装完会自动检查运行库':
      'Changes speed and time scale for a target process — slow-mo or fast-forward games; checks the runtime after install',
    '游戏资源管理：CPU 亲和性、进程优先级与帧率联动，体积小、启动快':
      'Game resource control: CPU affinity, process priority and frame-rate linking; small and fast to start',
    '内置服务文件齐全': 'Bundled service files complete', '免运行时': 'No runtime needed',
    'Node 运行时': 'Node runtime', '可以指定本机路径': 'You can set a local path',
    /* 模块详情 */
    'INSTALLATION · 安装信息': 'INSTALLATION', '网页地址': 'URL', '呈现方式': 'Rendering',
    '窗口内嵌（webview）': 'Embedded window (webview)', '程序路径': 'Program path',
    '文件状态': 'File status', '未找到，可指定路径': 'Not found — set a path',
    '已找到可执行文件': 'Executable found', '服务地址': 'Service URL', '访问密码': 'Access password',
    'NOTES · 使用须知': 'NOTES', 'UPDATE · 本地副本更新': 'UPDATE · bundled copy',
    '已装版本': 'Installed version', '线上版本': 'Upstream version', '可更新': 'update available',
    '已是最新': 'Up to date', '尚未检查': 'Not checked yet', '分发方式': 'Distribution',
    '在线更新': 'Update online', '检查更新': 'Check updates', '导入更新包': 'Import package',
    '下载并安装': 'Download & install', '用本机已装好的': 'Use an existing local copy',
    '查看仓库': 'View repo', '准备中…': 'Preparing…', '服务日志': 'Service log',
    '卸载': 'Uninstall', '打开程序': 'Open app', '打开目录': 'Open folder', '管理员启动': 'Run as admin',
    '下载': 'Download', '最新版': 'Latest', '环境': 'Environment',
    'ABOUT · 介绍': 'ABOUT', '打开仓库': 'Open repo',
    '读取仓库简介': 'Read repo description', '重新读取简介': 'Refresh description',
    '翻译简介': 'Translate description', '重新翻译': 'Retranslate',
    '正在从 GitHub 读取仓库简介…': 'Reading repo description from GitHub…',
    '这个仓库没有填写简介。': 'This repo has no description.',
    '这个模块还没有简介。': 'This module has no description yet.',
    '来源仓库': 'Source repo', '安装时间': 'Installed',
    '这个工具是从 GitHub 仓库装进 vendor 的副本，不依赖电脑上装过原软件。':
      'This tool is a copy installed from its GitHub repo into vendor — it does not depend on the app being installed on the PC.',
    '要更新：在设置页或推荐页重新粘贴同一个仓库地址，会覆盖成最新发布包。':
      'To update: paste the same repo address again on Settings or Picks; ARCA replaces it with the latest release.',
    '不需要了可以「移除」，只从 ARCA 里摘掉，不会删除 GitHub 上的项目。':
      'When no longer needed, use Remove — it only drops the entry from ARCA and does not delete anything on GitHub.',
    /* 设置 */
    'LANGUAGE · 语言': 'LANGUAGE', '界面语言': 'Interface language',
    'SETUP · 设置': 'SETUP', '路径、更新与扩展': 'Paths, updates & extensions',
    '五个推荐工具默认都是未安装的，点「下载」才会从 GitHub 装进程序目录；装好之后这里能看到它们的路径与更新入口，下面还有从 GitHub 直接添加工具的入口。':
      'All five recommended tools start uninstalled — Download pulls them from GitHub into the program folder. Once installed, their paths and update entry points appear here, and further down you can add tools straight from GitHub.',
    '切换后立即生效；英文界面还在补齐，术语尽量保持原样。推荐页的「译成本机语言」也会按这里来。':
      'Takes effect immediately. English coverage is still being filled in, with product terms kept as-is. Translate to my language on Picks follows this setting too.',
    '还没测速': 'Not tested yet', '浏览…': 'Browse…', '测速失败，继续用直连': 'Speed test failed — staying direct',    '跟随系统': 'Follow system', '简体中文': 'Simplified Chinese', '英文': 'English',
    'NETWORK · GitHub 连通性': 'NETWORK · GitHub connectivity', '当前线路': 'Current route',
    '重新测速': 'Test again',
    'PROGRAM PATHS · 程序位置': 'PROGRAM PATHS',
    'MODULE UPDATES · 已装工具的更新': 'MODULE UPDATES', '批量操作': 'Batch actions',
    '一键在线更新': 'Update all online',
    'VIDEO SERVICE · 影视服务': 'VIDEO SERVICE', '监听地址': 'Listen address', '端口': 'Port',
    'GITHUB · 从仓库装工具': 'GITHUB · install from repo', '仓库地址': 'Repo URL',
    'PONDER · 思索': 'PONDER', '接口地址': 'Endpoint', '密钥': 'API key', '模型': 'Model',
    'EXTEND · 添加自己的软件': 'EXTEND · add your own software', '新增模块': 'New module',
    'UPDATE · 自动更新': 'UPDATE', '当前版本': 'Current version', '更新源': 'Update feed',
    '自动检查': 'Auto check', '检查': 'Check', '上次检查：': 'Last checked: ', '还没检查过': 'Never checked',
    'AUTOSTART · 随 ARCA 启动': 'AUTOSTART', '保存': 'Save', '恢复内置副本': 'Restore bundled copy',
    '设置已保存': 'Settings saved', '保存失败': 'Save failed', '内置': 'Bundled',
    '添加程序模块': 'Add app module', '添加网页模块': 'Add web module', '名称': 'Name',
    '英文代号': 'Slug', '路径': 'Path', '权限': 'Permissions', '需要管理员运行': 'Run as admin',
    '网址': 'URL', '添加': 'Add', '取消': 'Cancel', '确定': 'OK',
    /* 状态与提示 */
    '未安装': 'Not installed', '待下载': 'Not downloaded', '未运行': 'Not running',
    '运行中': 'Running', '已停止': 'Stopped', '已启动': 'Started', '启动中': 'Starting…',
    '启动失败：': 'Start failed: ', '未知': 'Unknown', '未知错误': 'Unknown error',
    '失败': 'Failed', '完成': 'Done', '已卸载': 'Uninstalled', '已移除': 'Removed',
    '全部已停止': 'All stopped', '能启动的都已经在运行了': 'Everything startable is already running',
    '正在启动本地影视服务…': 'Starting local streaming service…', '影视服务已停止': 'Streaming service stopped',
    '服务已在运行': 'Service is running', '服务未启动': 'Service is not running', '页面加载失败': 'Page failed to load',
    '刷新': 'Refresh', '浏览器打开': 'Open in browser', '停止服务': 'Stop service', '影视服务': 'Streaming service',
    '影视目录': 'Media directory',
    'PICKS — DAILY FROM GITHUB': 'PICKS — DAILY FROM GITHUB',
    '正在检查…': 'Checking…', '正在检查更新…': 'Checking for updates…', '正在更新…': 'Updating…',
    '正在解压…': 'Extracting…', '正在替换文件…': 'Replacing files…', '立即更新': 'Update now',
    '打开思索面板': 'Open Ponder panel',
    '搜 GitHub：pdf / ffmpeg / markdown / 截图…': 'Search GitHub: pdf / ffmpeg / markdown / screenshot…',
    '留空则用本地推理': 'Leave empty for local reasoning',
    '侧栏显示的名字': 'Name shown in the sidebar',
    '一句话描述（可不填）': 'One-line description (optional)',
    '例如：公司后台': 'e.g. internal dashboard',
    '留空': 'Leave empty',
    /* 推荐工具收起 / 恢复 */
    '全部恢复': 'Restore all', '恢复失败': 'Restore failed',
    '已恢复到左侧列表': 'Restored to sidebar', '推荐工具已全部恢复': 'All recommended tools restored',
    '从左侧移除，可在设置里恢复': 'Remove from sidebar (restore in Settings)',
    '五个推荐工具都在左侧列表里。没下载的会带「作者推荐」标，右端有「×」可以暂时收起；收起只隐藏条目，不删任何文件。':
      'All five recommended tools are in the sidebar. Tools that are not downloaded yet carry an “Author pick” tag and an “×” to hide them for now — hiding only removes the list entry and deletes no files.',
    '恢复后立刻回到左侧列表，不会重新下载。': 'Restored tools return to the sidebar immediately — nothing is re-downloaded.'
  }

  const keys = Object.keys(D)
  const SKIP = { SCRIPT: 1, STYLE: 1, TEXTAREA: 1, CODE: 1, PRE: 1 }
  const ATTRS = ['placeholder', 'title']
  let lang = 'zh-CN'
  let bound = false

  function conv (s) {
    const t = String(s).trim()
    if (!t) return s
    if (Object.prototype.hasOwnProperty.call(D, t)) {
      const lead = s.slice(0, s.indexOf(t))
      const trail = s.slice(s.indexOf(t) + t.length)
      return lead + D[t] + trail
    }
    let m = t.match(/^下载 · (.+)$/)
    if (m) return 'Download · ' + m[1].replace('Node 运行时', 'Node runtime').replace(/^约 /, '~ ')
    m = t.match(/^约 (.+) · 从 GitHub 下载$/)
    if (m) return '~' + m[1].replace('Node 运行时', 'Node runtime') + ' · from GitHub'
    m = t.match(/^下载 (.+)$/)
    if (m) return 'Download ' + m[1]
    m = t.match(/^(\d+) 个候选$/)
    if (m) return m[1] + ' candidates'
    m = t.match(/^已翻译 (\d+) 条简介$/)
    if (m) return 'Translated ' + m[1] + ' descriptions'
    m = t.match(/^v([\d.]+) · 可更新$/)
    if (m) return 'v' + m[1] + ' · update available'
    m = t.match(/^(\d+) KB\/s$/)
    if (m) return m[1] + ' KB/s'
    if (t === '还没有检查过') return 'Never checked'
    m = t.match(/^线路 (.+)$/)
    if (m) return 'Route ' + m[1]
    m = t.match(/^已收起 (\d+) 个$/)
    if (m) return m[1] + ' hidden'
    m = t.match(/^恢复 (.+)$/)
    if (m) return 'Restore ' + m[1]
    m = t.match(/^已从左侧移除 (.+)，设置页可以恢复$/)
    if (m) return 'Removed ' + m[1] + ' from the sidebar — restore it in Settings'
    m = t.match(/^搜索 “(.+)” · 共 (\d+) 个$/)
    if (m) return 'Search “' + m[1] + '” · ' + m[2] + ' results'
    m = t.match(/^搜索 “(.+)”$/)
    if (m) return 'Search “' + m[1] + '”'
    if (t.indexOf(' KB/s') >= 0 && t.indexOf(' · ') >= 0) {
      return t.replace(/github\.com 直连/g, 'github.com direct').split(' 失败').join(' failed')
    }
    return s
  }

  function fixNode (n) {
    if (n.nodeType === 3) {
      const p = n.parentNode
      if (!p || SKIP[p.nodeName]) return
      if (n.__arcaZh == null) n.__arcaZh = n.nodeValue
      const raw = n.__arcaZh
      if (lang === 'en') {
        const en = conv(raw)
        if (n.nodeValue !== raw && n.nodeValue !== en) n.__arcaZh = n.nodeValue
        const want = conv(n.__arcaZh)
        if (n.nodeValue !== want) n.nodeValue = want
      } else {
        const zh = n.__arcaZh
        const en = conv(zh)
        if (n.nodeValue !== zh && n.nodeValue !== en) n.__arcaZh = n.nodeValue
        if (n.nodeValue !== n.__arcaZh) n.nodeValue = n.__arcaZh
      }
    } else if (n.nodeType === 1) {
      for (let i = 0; i < ATTRS.length; i++) {
        const a = ATTRS[i]
        if (!n.hasAttribute || !n.hasAttribute(a)) continue
        const store = '__arcaZh_' + a
        if (n[store] == null) n[store] = n.getAttribute(a)
        const raw = n[store]
        const en = conv(raw)
        if (n.getAttribute(a) !== raw && n.getAttribute(a) !== en) n[store] = n.getAttribute(a)
        const want = lang === 'en' ? conv(n[store]) : n[store]
        if (n.getAttribute(a) !== want) n.setAttribute(a, want)
      }
      for (let c = n.firstChild; c; c = c.nextSibling) fixNode(c)
    }
  }

  function apply () {
    if (!document.body) return
    fixNode(document.body)
    document.documentElement.setAttribute('lang', lang === 'en' ? 'en' : 'zh-CN')
  }

  function start () {
    if (bound) return
    bound = true
    let queued = false
    const ob = new MutationObserver(() => {
      if (queued) return
      queued = true
      requestAnimationFrame(() => { queued = false; apply() })
    })
    ob.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS })
  }

  window.ArcaI18n = {
    setLang (v) {
      let want = v
      if (!want) want = (navigator.language || 'zh').toLowerCase().indexOf('zh') === 0 ? 'zh-CN' : 'en'
      lang = want === 'en' ? 'en' : 'zh-CN'
      apply()
    },
    getLang () { return lang },
    apply,
    start,
    conv
  }
})()
