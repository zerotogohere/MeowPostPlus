# 超级喵邮局 · MeowPostPlus

在电脑上搜索电子书，保存到本地，或者发送到微信读书和 Kindle。

## 下载与启动

| 系统 | 下载文件 | 启动方式 |
| --- | --- | --- |
| Windows 10 或 11 | `MeowPostPlus-Windows.exe` | 下载后双击。支持 x64、ARM64 和 x86。 |
| macOS 12 或更新版本 | `MeowPostPlus-macOS-Universal.zip` | 解压后把「超级喵邮局.app」拖到「应用程序」，然后双击。支持 Apple 芯片和 Intel。 |

从 [Releases](https://github.com/zerotogohere/MeowPostPlus/releases/latest) 获取这两个安装包。程序内置 Node.js 和 zlib，无需手动安装运行环境。新版沿用原有应用数据目录。Mac 包使用临时签名，首次打开请参照 [Apple 的说明](https://support.apple.com/zh-cn/102445)。

## 功能

- 同时搜索 Z-Library 和 LibGen，按来源查看版本和选择下载入口。
- 自动检查当前页 LibGen 图书的文件开头，边检查边显示通过的书目和进度。完整下载后核对文件的 MD5。
- 在设置中添加、启停和排序 LibGen 镜像。Z-Library 登录域名留空时使用 `https://z-lib.gd`。
- 通过微信读书官方网页传书。首次使用或登录过期时在官网窗口扫码。程序会自动选书、等待解析并核对书架。失败后可保留副本、重试或另存。
- 网页传书优先使用 Chrome 或 Edge，缺少时会尝试联网准备 Chromium。也可保存文件后在官网手动上传。

[使用与测试说明](./使用与测试说明.md) · [Mac 使用说明](./mac/使用说明.txt)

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
