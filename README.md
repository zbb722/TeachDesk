# TeachDesk

简体中文 · [English](README.en.md)

在第三方软件里示范一次操作，把它保存成可以编辑和回放的技能。

![运行任务](docs/run.png)

## 开始使用

支持 Apple Silicon Mac，需 macOS 14 或以上。应用仅做本机签名，未经 Apple 公证。

1. 首次使用时安装 [DSH](https://deepseek-harness.github.io/deepseek-harness/en/guide/computer-use-mcp) 运行环境。已安装可跳过。

   ```sh
   npm install --prefix "$HOME/.teachdesk/runtime" --no-audit --no-fund @deepseek-ai/dsh@0.3.0-rc.3 node@24.22.3
   ```

2. 打开 TeachDesk，点击「检查权限」。在 macOS「隐私与安全性」里为 **DSH Computer Use** 开启辅助功能。需要截图时再开启屏幕录制，否则使用控件文本。点击「定位授权程序」可在 Finder 中找到它。
3. 打开要操作的软件，在 TeachDesk 选择窗口、授权应用并连接 DSH。先用无敏感内容的测试窗口。
4. 选择「本地指令」，输入 `向下滚动 3 行`，发送并确认。还可以试试 `点击按钮 确定`、`点击 500,500`、`按 tab` 或 `输入 测试`。

**⇧⌘J** 快速输入　 **⇧⌘K** 全局停止　 **Esc** 在主窗口停止

每个动作单独审批。停止会取消后续步骤，已派发的操作无法撤回。输入文字和按键前，请保持目标应用只有一个可见窗口。

## 示范与回放

1. 在「示范教学」开始录制，切到目标窗口操作，再回来结束录制。每次最多记录 20 步点击和纵向滚动，滚动近似为 3 行。不录键盘和剪贴板。
2. 连接 DSH 时可勾选「改用按钮」。回放时按名称重新定位，缺失、重名或禁用时停止。坐标点击从窗口左上角算起，横纵范围均为 0–999，布局改变时需复核。
3. 点击「手动添加」补充按键或输入内容。用 `{{标题}}` 标记变量。生成草稿后，步骤和说明才会写入当前项目。
4. 进入「技能库」编辑、审核并启用。连接同一应用后即可填参回放。编辑器保留最近 30 次步骤修改。

## DeepSeek Flash

在「项目设置」填写 [DeepSeek API Key](https://platform.deepseek.com/api_keys)，或启动前设置 `DEEPSEEK_API_KEY`。应用内填写的密钥仅本次启动有效，所有项目共用。本地指令、录制和直接回放无需密钥。

输入自然语言任务，可选择已审核的示范并展开「参考内容」检查。授权发送后，每一步都会向 DeepSeek 提交任务、提示词、最多 5 行匹配知识、所选示范、已执行步骤和窗口截图或控件文本。每次最多 12 步，可能计费。

## 项目数据

- 项目、技能和执行记录保存在 `~/Library/Application Support/app.teachdesk.desktop/teachdesk.sqlite`。每个项目可授权一个应用，随时可在设置中撤销。
- YAML 包含项目名称、技能说明与历史步骤。导出前检查手填文字，按需附加提示词和知识库。授权、日志、截图和密钥不随包导出。导入后需重新审核。技能也可单独导出为 `SKILL.md`。

## 开发

安装 Node.js 24、Rust 稳定版和 Xcode 命令行工具。

```sh
npm ci
npm run setup:dsh
npm run desktop
```

- `npm run package` 构建应用到 `src-tauri/target/release/bundle/macos/`。
- `npm test` 和 `npm run test:rust` 运行单元测试。
- `npm run dev` 后另开终端执行 `npm run test:ui`，使用 Chrome 和模拟桌面接口。
- `npm run test:native` 在隔离的离线 Chrome 窗口中验证实际操作，需要 DSH 和辅助功能权限。

[MIT](LICENSE)
