# ARCA

**EVERYTHING IN ONE** —— 一个空壳式 Windows 工具聚合器。

> 官网（GitHub Pages）：**https://philip1145.github.io/ARCA/** · 下载最新版：见 [Releases](https://github.com/Philip1145/ARCA/releases)

ARCA 本身只有外壳：可以粘贴任意 GitHub 仓库地址，把带 Windows 发布包的工具装进来。

## 这个仓库包含什么

```
app/                 Electron 渲染层与主进程源码
  main.js            主进程：安装、更新、启动、翻译、GitHub 发布页兜底
  preload.js         IPC 桥
  catalog.js         五个推荐工具的目录
  package.json       运行时 package.json
  renderer/          页面（HTML / CSS / JS / i18n）
installer/           Windows 单文件安装器源码（C# / WinForms）
docs/                使用说明、第三方说明、免责声明
updates/             更新清单示例
```

## 不包含什么

为了遵守 GitHub 单文件 100 MB 限制，也为了避免把第三方二进制混进源码仓库，这里**不包含**：

- `Arca.exe` 与 Electron 运行时（约 239 MB）
- `vendor/` 下由用户下载的第三方工具
- 安装包 `ARCA-Setup-*.exe`
- `tools/7z.exe`、`tools/7z.dll`（构建/运行时从 7-Zip 官方获取）

安装包放在本仓库的 **Releases** 中；第三方工具由 ARCA 在用户机器上按需下载，仓库不 redistributing 它们。

## 本地运行

需要 Node.js 与 Electron：

```bash
npm install --save-dev electron
npx electron app
```

`app/main.js` 是 Electron 主进程入口。Windows 上部分功能依赖 PowerShell、`tasklist` / `taskkill` 和 7-Zip。

## 构建安装包

`installer/` 是单文件安装器的 C# 源码（`Setup.cs`、`Uninst.cs`、`pepatch.cs`）。安装器把 Electron 程序目录压成 `payload.7z`，追加到安装器 exe 尾部，再签名。具体资源清单与编译参数见 `installer/Setup.cs` 顶部的资源读取逻辑。

## 功能要点

- GitHub 自定义工具：自动挑 Windows 资产、优先完整安装包、必要时补 .NET 桌面运行时
- GitHub API 被限流（403）时自动改读仓库发布页，不再卡在 403
- 仓库简介自动翻译成中文，英文原文附在下方
- 更新成功后「可更新」标签立即消失，不需要重启
- 推荐工具在线更新：分段下载自动重试 + 超时回退单连接，更新前自动停掉运行中的程序，失败自动清理临时目录
- ARCA 本体更新检查：直接读取 GitHub Releases，发现新版本时侧栏「设置」旁出现可更新小箭头，设置页一键下载更新包并自动重启

## 官网

`docs/index.html` 是 ARCA 的单文件官网，由 GitHub Pages（分支 `main`，目录 `/docs`）托管。修改后推送到 `main` 即可自动重新发布。

## 许可证

MIT，见 [LICENSE](LICENSE)。第三方组件与工具的许可证见 [docs/THIRD-PARTY.md](docs/THIRD-PARTY.md)。
