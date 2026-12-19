# TeachDesk

[简体中文](README.md) · English

TeachDesk is an open-source desktop assistant. Demonstrate a task in an application you already use, save the steps as a skill, and replay it with new values.

For example, to label a series of charts, show TeachDesk how to select the title field and add a text step with `{{title}}`. For each new chart, enter its title, review the steps, and approve each action.

![TeachDesk task view](docs/run.png)

## How it works

- **Run** controls desktop applications through [DeepSeek Harness (DSH)](https://deepseek-harness.github.io/deepseek-harness/en/guide/computer-use). Global auto mode is the default, connecting on demand and switching applications automatically, or you can lock to a single window from the top bar. Supports natural-language tasks, direct commands, and skill replay.
- **Unified Floating Assistant & Live Supplements** merges quick input (`⇧⌘J` / `Ctrl+Shift+J`) and the execution HUD into a single always-on-top compact window. Click **补充** (or press the shortcut) mid-run to pause desktop dispatch immediately, add a new requirement, and replan from a fresh observation with your latest instruction taking precedence.
- **Teach** records clicks, app switches, and vertical scrolling, automatically merging consecutive scrolls, flagging drags, and folding redundant bounces (with one-click restore). The recorder ignores keystrokes and clipboard contents.
- **Skills** displays steps in natural language by default, with expandable technical details, per-step intent editing, parameter suggestions, and multi-demo fusion (**补充示范**) that preserves edit history and requires re-approval. Export as `SKILL.md` or share a project as YAML.
- **Projects** keep prompts, knowledge, skills, experiences, activity logs, and application permissions separate.

## Platforms

| Platform | Features | Floating assistant | Global stop |
| --- | --- | --- | --- |
| macOS 14+ · Apple Silicon | Global/window control, smart recording, and named buttons | ⇧⌘J | ⇧⌘K |
| Windows x64 · Preview | Window control and recording, pending compatibility testing | Ctrl+Shift+J | Ctrl+Shift+K |

On macOS, enable Accessibility for **DSH Computer Use** in Privacy & Security. Screen Recording enables screenshots. Without it, TeachDesk reads accessibility text. Keep only one target application window visible when entering text or pressing keys.

Windows requires the WebView2 Runtime. Run both applications as a standard user. The preview uses relative coordinates and does not support named buttons. Some applications may ignore simulated input.

## Quick start

Install Node.js 24, stable Rust, and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/). From the repository root, run the following commands.

```sh
npm ci
npm run setup:dsh
npm run desktop
```

For a packaged app, install Node.js 24 and run `npm run setup:dsh` once. On macOS, run it in the repository. On Windows, run it in the extracted portable folder and keep the DLL alongside `TeachDesk.exe`.

The interface is in Chinese.

1. Start directly in global auto mode—enter a task and TeachDesk connects on demand—or pick and authorize a specific window from the top-left selector.
2. Choose **本地指令** (Direct commands). Try `按 tab` to press Tab or `向下滚动 3 行` to scroll down three lines. Review and confirm the action.
3. Start recording in **示范教学** (Teach) and demonstrate your workflow. When stopped, TeachDesk cleans redundant steps automatically while allowing you to restore folded events or select matched button names. Coordinates run from 0 to 999 on each axis from the top left.
4. Create a draft and approve it in **技能库** (Skills). In global mode, any approved skill can run directly and switch to its target app automatically; in single-window mode, cross-app skills prompt before switching scope.

In single-window mode, each project authorizes an application. Confirm actions individually or choose continuous execution. Press Esc in the main window or use the global stop shortcut to cancel pending steps. Dispatched actions cannot be undone.

## Live corrections

Hold **F8** during an AI task. Wait for the window border to turn amber, then show TeachDesk what to do. Release the key to discard queued actions and replan from the current window, keeping your confirmation mode. For hands-free control, click **接管** in the compact window (with an optional short note) and then **继续执行**. You can choose F7 or F9 in Settings. Some keyboards require Fn.

Enable **在当前项目中记住我的纠正** in Settings to save reusable corrections after a completed task. Future tasks in the same project and application can use these suggestions. Under **技能 → 经验**, edit, forget, or convert a suggestion into a skill. After three successful reuses, replayable suggestions become drafts for review. Drag gestures provide context but cannot be replayed automatically.

## DeepSeek Flash and data

Direct commands, recording, and skill replay work without a key. Enter a [DeepSeek API key](https://platform.deepseek.com/api_keys) in **设置** or set `DEEPSEEK_API_KEY` for AI tasks. Keys entered in Settings are stored in the application's SQLite database and shared across projects.

With screen access enabled, planning sends DeepSeek the task, prompt, relevant knowledge, selected demonstration, recent conversation, actions, and a screenshot or accessibility text. After a takeover, the planner also receives the last observation if available and pointer actions in the target window. The correction recorder does not read keystrokes or clipboard data. Screen content may still be sensitive. Each AI task allows up to 12 steps and may incur API charges.

Long-term learning is off by default. When enabled, a project can store summaries and replayable pointer steps. Each planning turn can use up to three matching suggestions. Project exports exclude experience records, unapproved drafts created from them, keys, permissions, logs, and screenshots. Exported skills include their steps and manually entered content. Imported skills require review.

## Build and test

- `npm run package` builds the macOS app. On Windows, `npm run package:windows` builds the NSIS installer.
- `npm test` and `npm run test:rust` run unit tests.
- Start `npm run dev`, then run `npm run test:ui` in another terminal to test interactions with Chrome and a simulated desktop bridge.
- `npm run test:native` verifies DSH actions in an isolated, offline Chrome window on macOS.
- `npm run test:transitions` checks that TeachDesk discards stale clicks across popup and page changes in an isolated, offline Edge window, in both single-window and global modes.

[MIT](LICENSE)
