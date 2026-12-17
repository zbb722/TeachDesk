# TeachDesk

[简体中文](README.md) · English

Demonstrate a task in a desktop application, then save it as an editable skill you can replay.

![Run a task](docs/run.png)

## Get started

Requires an Apple Silicon Mac running macOS 14 or later. The app is ad-hoc signed and has not been notarized. The interface is in Chinese.

1. Install the [DSH runtime](https://deepseek-harness.github.io/deepseek-harness/en/guide/computer-use-mcp) once.

   ```sh
   npm install --prefix "$HOME/.teachdesk/runtime" --no-audit --no-fund @deepseek-ai/dsh@0.3.0-rc.3 node@24.22.3
   ```

2. Open TeachDesk and select 检查权限. Grant **DSH Computer Use** Accessibility access in macOS Privacy & Security. Enable Screen Recording for screenshots or use accessibility text. Select 定位授权程序 to locate the helper in Finder.
3. Open a non-sensitive test window in the target app. Select the window, authorize the app and connect DSH.
4. Choose 本地指令, enter `向下滚动 3 行` to scroll down three lines and confirm. Try `点击按钮 Confirm`, `点击 500,500`, `按 tab` or `输入 Test`.

**⇧⌘J** Quick input　 **⇧⌘K** Global stop　 **Esc** Stop in the main window

Approve each action individually. Stopping cancels pending actions. It cannot undo dispatched actions. Keep only one visible window in the target app for text and key input.

## Teach and replay

1. Start recording in 示范教学, perform the task in the target window and return to stop recording. Each recording holds up to 20 clicks and vertical scrolls. Scrolling is approximated as three lines. Keyboard and clipboard contents are excluded.
2. When connected, check 改用按钮 to target a button by name. Replay stops for missing, ambiguous or disabled buttons. Coordinate clicks use 0–999 on each axis from the top left. Review them after layout changes.
3. Use 手动添加 to add key or text steps. Mark parameters with `{{title}}`. Generating a draft saves the steps and notes in the project.
4. Edit and approve the draft in 技能库. Connect to the same application to fill parameters and replay. The editor retains the last 30 step revisions.

## DeepSeek Flash

Enter a [DeepSeek API key](https://platform.deepseek.com/api_keys) in 项目设置 or set `DEEPSEEK_API_KEY` before launch. Keys entered in the app are shared across projects for the current session. Local commands, recording and direct replay need no key.

Enter a task, optionally select an approved demonstration, and inspect 参考内容. With your consent, each request sends the task, project prompt, up to five matching notes, selected demonstration, completed steps and current window screenshot or accessibility text. Runs are limited to 12 actions. API charges may apply.

## Project data

- Projects, skills and history are stored in `~/Library/Application Support/app.teachdesk.desktop/teachdesk.sqlite`. Each project has one revocable application grant.
- YAML exports include the project name, skill notes and step history. Review literal text before sharing. Prompts and knowledge are optional. Grants, logs, screenshots and keys are excluded. Imported skills require review. Export individual skills as `SKILL.md`.

## Development

Install Node.js 24, stable Rust and Xcode Command Line Tools.

```sh
npm ci
npm run setup:dsh
npm run desktop
```

- `npm run package` builds into `src-tauri/target/release/bundle/macos/`.
- `npm test` and `npm run test:rust` run unit tests.
- Run `npm run dev`, then `npm run test:ui` in a second terminal for Chrome tests with mock IPC.
- `npm run test:native` exercises real actions in an isolated offline Chrome window. Requires DSH and Accessibility access.

[MIT](LICENSE)
