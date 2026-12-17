# TeachDesk

简体中文 · [English](README.en.md)

TeachDesk 是一款开源桌面助手。你可以在常用软件里演示一遍操作，把步骤保存为技能，再换一组参数重复使用。

例如，给一批图表填写标题时，先演示如何选中标题框，再添加输入步骤 `{{标题}}`。下次运行时，填入新的标题，核对步骤并逐项确认。

![TeachDesk 运行任务](docs/run.png)

## 工作方式

- **运行任务**　通过 [DeepSeek Harness（DSH）](https://deepseek-harness.github.io/deepseek-harness/en/guide/computer-use) 连接已打开的第三方软件。可以发送自然语言任务，也可以直接指定点击、输入、按键和滚动。
- **示范教学**　记录目标窗口里的点击和纵向滚动。支持手动补充按键、文字和参数。每次最多录制 20 步，不采集键盘输入和剪贴板内容。
- **技能库**　编辑步骤、查看历史、审核并启用技能。可以导出单个 `SKILL.md`，也可以通过 YAML 分享项目。
- **项目设置**　每个项目分别管理系统提示词、知识、技能、执行记录和应用授权。

## 平台

| 平台 | 支持范围 | 快速输入 | 全局停止 |
| --- | --- | --- | --- |
| macOS 14+ · Apple Silicon | 窗口操作、示范录制、按名称定位按钮 | ⇧⌘J | ⇧⌘K |
| Windows x64 · 预览 | 窗口操作与示范录制，第三方软件兼容性待验证 | Ctrl+Shift+J | Ctrl+Shift+K |

macOS 需要在「隐私与安全性」中为 **DSH Computer Use** 开启辅助功能。开启屏幕录制可使用截图，否则通过控件文本观察窗口。输入文字或按键时，目标应用只保留一个可见窗口。

Windows 需要 WebView2 运行时。请使用普通用户权限运行 TeachDesk 和目标软件。预览版使用相对坐标定位，暂不支持按名称点击。部分软件可能忽略模拟输入。

## 快速开始

准备 Node.js 24、Rust 稳定版和 [Tauri 开发环境](https://v2.tauri.app/start/prerequisites/)，在项目目录执行以下命令。

```sh
npm ci
npm run setup:dsh
npm run desktop
```

使用应用包时，安装 Node.js 24 后执行一次 `npm run setup:dsh` 即可安装 DSH。macOS 用户在项目目录执行。Windows 用户可直接在便携包解压目录执行，启动时请将 DLL 与 `TeachDesk.exe` 放在一起。

1. 打开目标软件，在「运行任务」中选择窗口，授权应用并连接 DSH。
2. 选择「本地指令」，试试 `按 tab` 或 `向下滚动 3 行`。发送后核对并确认操作。
3. 打开「示范教学」，开始录制，切换到目标窗口操作，再回来结束录制。坐标以窗口左上角为原点，横纵范围均为 0–999。布局变化后请重新核对。
4. 生成技能草稿，在「技能库」审核并启用。连接同一应用后即可填参回放。

每个项目可授权一个应用，每个动作单独确认。主窗口按 Esc 或使用全局停止快捷键可取消后续步骤。已经派发的操作无法撤回。

## DeepSeek Flash 与数据

本地指令、示范录制和直接回放无需密钥。自然语言任务使用 [DeepSeek API Key](https://platform.deepseek.com/api_keys)，可在「项目设置」填写，或通过环境变量 `DEEPSEEK_API_KEY` 提供。界面填写的密钥仅在当前会话中有效，所有项目共用。

授权发送后，每一步都会向 DeepSeek 提交任务、提示词、最多 5 行匹配知识、所选示范、已执行步骤和窗口截图或控件文本。每次任务最多 12 步，可能产生 API 费用。

项目数据保存在应用数据目录下的 SQLite 数据库。YAML 包含技能说明、手动输入的内容和历史步骤，可选附加提示词和知识。密钥、授权、日志和截图不随项目导出。导入的技能需要重新审核。

## 构建与测试

- `npm run package` 构建 macOS 应用，`npm run package:windows` 在 Windows 上构建 NSIS 安装包。
- `npm test` 和 `npm run test:rust` 运行单元测试。
- `npm run dev` 启动后，在另一终端运行 `npm run test:ui`，使用 Chrome 和模拟桌面接口检查交互。
- `npm run test:native` 在 macOS 的独立离线 Chrome 窗口中验证 DSH 操作。

[MIT](LICENSE)
