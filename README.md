# Weave Sidebar

Tabby 桌面版侧栏插件。可以把一次排查涉及的终端临时编成彩色会话组，保留原来的连接配置，并让 SFTP 文件列表跟随 SSH 终端当前目录。

[离线安装与升级](INSTALL.zh-CN.md) · [更新日志](CHANGELOG.md) · [构建记录](https://github.com/Gardeniafa/tabby-better-sidebar-enhanced/actions/workflows/build.yml)

## 安装

仓库名为 `tabby-better-sidebar-enhanced`，Tabby 中的插件名为 **Weave Sidebar**，安装目录名为 `tabby-weave`。

1. 在[构建记录](https://github.com/Gardeniafa/tabby-better-sidebar-enhanced/actions/workflows/build.yml)中打开一次成功的 `master` 构建，下载 **Artifacts** 下的 `weave-sidebar-offline`。解压后可得到插件 ZIP 和 SHA-256 校验文件。已有 `tabby-weave-1.2.0-offline.zip` 时可直接进行下一步。
2. 在 Tabby 的 **设置 → 插件 → 插件文件夹** 打开插件目录。先禁用旧版 Better Sidebar 或 Better Sidebar Mod，再完全退出 Tabby。
3. 解压插件 ZIP，将其中的 `tabby-weave` 文件夹放入 `plugins/node_modules/`。如果是升级，先将同名旧目录移到插件目录外备份。重启 Tabby 即可。

Windows、macOS 和 Linux 共用同一个离线包。安装端无须 Node.js 或 npm。若仓库尚未启用 Actions 或构建产物已过期，可按下方步骤从源码打包。各平台路径、回退方法及 Shell 集成见[中文指南](INSTALL.zh-CN.md)。

## 会话组

把标签拖到另一个独立标签的中间，预览会显示两边的会话名。松手即可建组。拖到边缘可排序，拖到已有组名可加入该组。

![把 redis-02 拖到 api-01 上，预览即将合并的两个会话](docs/screenshots/group-drag.png)

**新会话自动创建分组** 默认开启。来自同一 Tabby 配置组的会话会自动合并，组名用加粗斜体标识。混入其他来源时显示“混合组”，移出后恢复。手动改名的组会保留自定义名称。关闭自动分组后，新标签独立打开，已有标签保持原位。

把组首标签往左拖，或把组尾标签往右拖，看到 **松手移出分组** 时松手，标签就会留在原组旁边。也可以直接拖进另一组。拖动组名可整体排序，右键组名可改名、换色、解散分组或关闭全组。

![右键组名打开会话组菜单](docs/screenshots/group-editor.png)

## 分屏和同步输入

选中目标终端，将另一个标签拖到终端边缘即可分屏。拖动分屏工具栏的点阵手柄回到标签栏空白处，可拆回独立标签。两种操作都保留当前连接。

按 **Alt+B** 打开侧栏。“配置 / SFTP”下方提供 **自动分组** 和 **固定编号**。固定编号默认关闭，开启后数字快捷键跟随标签，排序、换组和关闭其他标签都不会改变编号。

同一标签内有多个已连接终端时，点击 **同步输入**，或使用原“聚焦所有标签页”的快捷键。默认全部勾选，在任一已勾选终端输入或粘贴都会同步到其他已勾选终端。取消勾选后，该分屏可单独操作。**输入密码或令牌前请先停止同步。**

![侧栏显示两个参与同步的会话，每个终端手柄前都有复选框](docs/screenshots/synchronized-input.png)

同步期间锁定分屏布局。点击 **停止同步** 或再次按快捷键即可解锁。切换标签或会话断开时自动停止。详见[分屏与多会话同步输入](INSTALL.zh-CN.md#三分屏与多会话同步输入)。

## SFTP

在主机名旁打开 **跟随**。所有 SSH 主机共用此开关。远端 Shell 需通过 OSC 7 或 OSC 1337 报告路径，未收到报告时会显示时钟。可按[安装指南](INSTALL.zh-CN.md)配置可选的 Bash、Zsh 或 Fish 脚本。

长路径独占一行，可横向滚动。右键表头或点击工具栏最右侧的按钮选择显示列、大小单位和时间精度。拖动表头分隔线调整列宽，双击可恢复默认值。属主和属组优先显示名称，其次显示 UID、GID。

| 选择列和格式 | 查看文件列表 |
| --- | --- |
| ![显示设置面板](docs/screenshots/sftp-columns.png) | ![显示精确字节、时分秒、属主和属组](docs/screenshots/sftp-list.png) |

## 从源码构建

构建环境使用 Node.js 22、npm 和 Python 3。在项目根目录执行以下命令。

```sh
npm ci --ignore-scripts
npm run lint:i18n
npx --no-install tsc --noEmit
npm test
npm run package:offline
```

生成的离线包和校验文件位于 `release/`。GitHub Actions 对分支推送和拉取请求执行同样的检查，上传离线构建产物。此项目不发布到 npm。

开发验证使用 Linux x64 的 Tabby 1.0.238，包含实际拖放、设置布局和本地模拟 SSH/SFTP 会话。Windows 和 macOS 尚未实机验证。

## 来源和许可

本项目基于 [Hao-World/tabby-better-sidebar-mod 的 87f3601](https://github.com/Hao-World/tabby-better-sidebar-mod/tree/87f36017613cd961630d68349f38d91b41ed966f)，原项目为 [TooMuhtsh/tabby-better-sidebar](https://github.com/TooMuhtsh/tabby-better-sidebar)。继续采用 [MIT 许可证](LICENSE)，并保留[第三方声明](THIRD-PARTY-NOTICES.md)。

[上游英文文档](README.upstream.md) · [上游法文文档](README.fr.md)
