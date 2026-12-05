# THIRD-PARTY — ARCA 推荐工具的上游清单

ARCA 本身是一个空壳外壳：安装包里**不预装**下列任何程序。使用者点「下载」时，ARCA 会从各自
的 GitHub 最新发布（走国内镜像）下载上游原始包并解包到 `vendor` 目录，不解包、不修改二进制。
再次分发这些程序时请保留本文件及各程序的许可证文本。

| 程序 | 识别用的发布资产 | 上游仓库 | 许可证 | 源码获取 |
| --- | --- | --- | --- | --- |
| LibreTV | `libretv-*-standalone.tar.gz` | https://github.com/LibreSpark/LibreTV | AGPL-3.0-or-later | 上述仓库（含构建脚本） |
| Folia | `Folia-Setup-*.exe` | https://github.com/chthollyphile/folia-major | AGPL-3.0 | 上述仓库 |
| Filee | `Filee-*-win-Portable.zip` | https://github.com/KnifeLemon/Filee | MIT | 上述仓库；第三方组件见其 THIRD-PARTY-NOTICES.md |
| OpenSpeedy | `OpenSpeedy-*-portable-signed.zip` | https://github.com/game1024/OpenSpeedy | GPL-3.0 | 上述仓库 |
| Pavise | `Pavise-*.zip` | https://github.com/dulaiduwang003/Pavise-Game | GPL-3.0 | 上述仓库 |

## 附带的其他组件

- Electron / Chromium —— ARCA 壳自带 LICENSE.electron.txt 与 LICENSES.chromium.html，请勿删除。
- Node.js（便携运行时）—— MIT。仅在安装 LibreTV 时从 npmmirror 下载 v22.14.0 win-x64，
  解压到 `vendor\libretv\runtime`，供影视站的 Next.js standalone 使用。
- Microsoft Visual C++ 运行库（vc_redist.x64）—— 微软官方再分发许可。仅在检测到系统缺少
  vcruntime140 / msvcp140 时提示下载安装。
- 7-Zip —— LGPL / unRAR 限制条款。ARCA 内置 `resources\app\tools\7z.exe`，仅用于解包下载到的
  发布包，以及安装程序自身解包 payload。

## 说明

- ARCA 自身的外壳代码（main.js / preload.js / catalog.js / renderer）由整合者编写，不含上述
  项目的源码。
- 如需 GPL/AGPL 程序的完整对应源码，请到上表仓库获取对应 tag；ARCA 未对其做任何修改。
- 本外壳非官方分发，未获得上述任何项目的背书。
- 使用者也可以从任意 GitHub 仓库安装工具，那一部分由使用者自行判断来源与许可。
