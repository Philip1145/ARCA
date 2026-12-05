/* ARCA 推荐工具目录：全部来自 GitHub，首次启动不预装，点一下才下载 */

const CATALOG = [
  {
    key: 'video',
    slug: 'libretv',
    han: '影',
    en: 'LibreTV',
    title: '影视聚合',
    desc: '本地影视聚合站：内置片源检索与播放页，装好后在窗口里直接看，不依赖外部浏览器',
    kind: 'server',
    accent: '#8a6d1f',
    repo: 'LibreSpark/LibreTV',
    assetRe: 'standalone\\.tar\\.gz$',
    archive: 'tar.gz',
    serverEntry: 'server.js',
    envNode: true,
    exe: 'server.js',
    approxMB: 9,
    sizeNote: '9 MB + Node 运行时',
    license: 'AGPL-3.0-or-later'
  },
  {
    key: 'music',
    slug: 'folia',
    han: '乐',
    en: 'Folia',
    title: '沉浸歌词',
    desc: '全屏沉浸式歌词播放器，AI 生成配色主题，本地曲库与在线曲库随旋律流动',
    kind: 'app',
    accent: '#4f8f8a',
    repo: 'chthollyphile/folia-major',
    assetRe: 'Folia-Setup-.*\\.exe$',
    archive: 'exe',
    exe: 'Folia.exe',
    approxMB: 252,
    sizeNote: '约 252 MB',
    license: 'AGPL-3.0'
  },
  {
    key: 'files',
    slug: 'filee',
    han: '文',
    en: 'Filee',
    title: '文件总管',
    desc: '多格式文件管理与预览：PDF、Office、CAD、图片、压缩包，一次装好直接用',
    kind: 'app',
    accent: '#8a7bb0',
    repo: 'KnifeLemon/Filee',
    assetRe: 'win-Portable\\.zip$',
    archive: 'zip',
    exe: 'Filee.exe',
    approxMB: 172,
    sizeNote: '约 172 MB',
    license: 'MIT'
  },
  {
    key: 'speed',
    slug: 'openspeedy',
    han: '速',
    en: 'OpenSpeedy',
    title: '变速引擎',
    desc: '给指定程序做变速与时间缩放，游戏慢放快进都靠它，装完会自动检查运行库',
    kind: 'app',
    accent: '#c1632f',
    elevate: true,
    repo: 'game1024/OpenSpeedy',
    assetRe: 'portable-signed\\.zip$',
    archive: 'zip',
    exe: 'openspeedy.exe',
    approxMB: 5,
    sizeNote: '约 5 MB',
    license: 'GPL-3.0'
  },
  {
    key: 'tune',
    slug: 'pavise',
    han: '稳',
    en: 'Pavise',
    title: '性能调度',
    desc: '游戏资源管理：CPU 亲和性、进程优先级与帧率联动，体积小、启动快',
    kind: 'app',
    accent: '#3f6fa8',
    elevate: true,
    repo: 'dulaiduwang003/Pavise-Game',
    assetRe: 'Pavise-.*\\.zip$',
    archive: 'zip',
    exe: 'Pavise.exe',
    approxMB: 2,
    sizeNote: '约 2 MB',
    license: 'GPL-3.0'
  }
];

/* LibreTV 是 Next.js standalone 包，需要一份 Node 运行时；从国内镜像取，避免直连 nodejs.org */
const NODE_RUNTIME = {
  version: 'v22.14.0',
  dirName: 'node-v22.14.0-win-x64',
  urls: [
    'https://registry.npmmirror.com/-/binary/node/v22.14.0/node-v22.14.0-win-x64.zip',
    'https://npmmirror.com/mirrors/node/v22.14.0/node-v22.14.0-win-x64.zip',
    'https://nodejs.org/dist/v22.14.0/node-v22.14.0-win-x64.zip'
  ]
};

const VC_RUNTIME_URLS = [
  'https://aka.ms/vs/17/release/vc_redist.x64.exe'
];

module.exports = { CATALOG, NODE_RUNTIME, VC_RUNTIME_URLS };
