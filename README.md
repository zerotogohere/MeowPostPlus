# 超级喵邮局 · MeowPostPlus

输入书名、作者或 ISBN，一次搜索 Z-Library、LibGen 和 Yandex。你可以对比不同版本，保存到电脑，或发送到微信读书和 Kindle。已有电子书也可以直接导入。

## 下载与启动

| 系统 | 一键启动版 | 打开方式 |
| --- | --- | --- |
| Windows 10 / 11 | [下载 Windows 版](https://github.com/zerotogohere/MeowPostPlus/releases/latest/download/MeowPostPlus-Windows.exe) | 双击 EXE。支持 x64、ARM64 和 x86。 |
| macOS 12 及以上 | [下载 Mac 通用版](https://github.com/zerotogohere/MeowPostPlus/releases/latest/download/MeowPostPlus-macOS-Universal.zip) | 解压 ZIP，把「超级喵邮局.app」拖到「应用程序」后打开。支持 Apple 芯片和 Intel。 |

[全部版本](https://github.com/zerotogohere/MeowPostPlus/releases) · [最新文件的 SHA-256 校验值](https://github.com/zerotogohere/MeowPostPlus/releases/latest/download/SHA256SUMS.txt) · [Windows 使用说明](./使用与测试说明.md) · [Mac 使用说明](./mac/使用说明.txt)

程序内置 Node.js 和 zlib，双击后会在默认浏览器打开本机页面。Yandex 网页搜索和微信读书传书优先使用电脑上的 Chrome 或 Edge。缺少这两种浏览器时，程序会尝试联网下载 Chromium。

**从旧版升级**请先点击右上角「退出超级喵邮局」，再替换程序。新版沿用本机的账号和设置。Mac 版使用本地临时签名，未经过 Apple 公证，首次打开请查看 [Apple 的说明](https://support.apple.com/zh-cn/102445)。

## v1.5.0 更新

- 新增 Yandex 网页搜索。默认使用专用浏览器，配置 API 后只使用接口。
- 相同的 Yandex 搜索可复用 30 分钟内的结果，支持手动刷新。
- 修复窗口较矮时左下角账号和下载额度显示不全的问题。中间菜单可以独立滚动，左上角名称保持单行。

## 搜书和传书

| 搜索来源 | 如何使用 | 搜索结果 |
| --- | --- | --- |
| Z-Library | 在「账号与连接」登录。域名留空时使用 `https://z-lib.gd`。 | 图书版本、下载和传书入口 |
| LibGen | 可直接搜索。在「偏好设置」管理镜像。 | 默认逐本检查文件开头，边检测边显示可读版本和进度 |
| Yandex | 可直接搜索，也可在搜索框下点击「Yandex」配置 API。 | 网页标题、摘要和原网站链接 |

LibGen 的进度 `10/25` 表示本页 25 本书中已检查 10 本。文件开头可读时，程序会显示对应书卡。完整下载后还会核对文件的 MD5。

**发送到微信读书**时，在书卡上点「微信读书」，或在「传送任务」里选择本地文件。首次使用或登录过期时，在官网窗口扫码。程序会自动选书、等待解析并核对书架。若未确认入架，可在「传送任务」重试或另存文件。

## Yandex 搜索模式

- **内置浏览器**为默认模式。遇到人机验证时，点「打开内置浏览器验证」，在弹出的专用窗口中手动完成。程序最多等待 5 分钟，读取成功后自动把结果显示在搜索页。程序通过 [Playwright](https://github.com/microsoft/playwright) 管理独立的浏览器资料目录，与微信读书分开。网站允许保存的状态会保留，之后仍可能需要重新验证。
- **官方 API**需要填写目录 ID 和 API 密钥。启用后只查询接口，失败时显示错误。接口按次计费，密钥只在本次运行中保留。点击「清除密钥，使用内置浏览器」或退出应用即可恢复默认模式。[开通指南](https://yandex.cloud/en/docs/search-api/quickstart) · [计费说明](https://yandex.cloud/en/docs/search-api/pricing)
- **缓存**最多保存 64 条成功查询，每条保留 30 分钟。格式、语言和精确匹配会影响搜索词。点「刷新结果」可重新查询。退出程序或更改接口配置会清空缓存。

## 与上游项目的关系

- 原版 [uinipan/meowpost](https://github.com/uinipan/meowpost) 提供图形界面、本地服务和传送任务。超级喵邮局基于该项目 1.3.0 的 [6cf3951 提交](https://github.com/uinipan/meowpost/commit/6cf3951cdf51e4d9f380ba15fc078b43e69c3036) 改造，并保留原版提交历史与 MIT 许可证。
- [heartleo/zlib](https://github.com/heartleo/zlib) 提供 Z-Library 搜索、下载和 Kindle 投递。本项目打包 [v0.0.16 对应源码](https://github.com/heartleo/zlib/tree/1484717de019f2f4b8bff6cb862f88d0acdc8c56)，并在构建时应用从标准输入读取登录密码的改动。
- 微信读书网页自动化参考 [Schotify](https://github.com/IsshikiHugh/schotify/tree/main/tools/weread_uploader) 和 [WeRead Forge](https://github.com/Usemaster/weread-forge/tree/main/src/weread_forge)。

## 从源码构建

在 x64 Windows 上准备 PowerShell 7、Git、Node.js 22 或更新版本及 Python。Mac 打包另需 Python 的 Pillow。下列命令会把工具和依赖下载到项目目录。

```powershell
./prepare-build.ps1
./build-cli.ps1
./build.ps1
python -m pip install Pillow
./build-mac.ps1
```

两个成品都输出到 `dist/`。构建脚本下载固定版本的工具并核对 SHA-256。发布包随附第三方许可。项目使用 [MIT 许可证](./LICENSE)。
