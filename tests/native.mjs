// Explicit opt-in integration test. A fresh, single-window chrome profile, no remote content.
import { chromium } from 'playwright-core'
import { mkdirSync } from 'node:fs'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import assert from 'node:assert/strict'
const mac = process.platform === 'darwin'
if (mac) {
  mkdirSync('.local', { recursive: true })
  execFileSync('clang', [
    '-fobjc-arc',
    '-framework',
    'AppKit',
    '-framework',
    'CoreGraphics',
    '-framework',
    'ApplicationServices',
    'tests/outline.m',
    '-o',
    '.local/outline-test',
  ])
}
const server = await chromium.launchServer({
  channel: 'chrome',
  headless: false,
  args: ['--window-size=760,620', '--disable-background-networking', '--force-renderer-accessibility'],
})
let outlineExit
try {
  const browser = await chromium.connect(server.wsEndpoint())
  const page = await browser.newPage({ viewport: null, offline: true })
  await page.setContent(
    `<title>TeachDesk Test</title><style>body{margin:0;height:400vh;font:24px system-ui}input{position:fixed;inset:10%;width:80%;height:80%;font-size:40px}</style><input placeholder="TeachDesk Test"><button style="position:fixed;top:6px;left:30px" onclick="checks.button=true;this.innerText='Done'">TeachDesk Confirm</button><script>window.checks={};for(const name of ['click','wheel','keydown'])document.addEventListener(name,e=>{checks[name]=true;if(name==='click')document.querySelector('button').style.left='55%';if(e.key==='Tab')checks.tab=true;document.title='TeachDesk '+name})</script>`,
  )
  await page.bringToFront()
  if (mac) {
    const overlay = spawn('.local/outline-test', [String(server.process().pid)], {
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    outlineExit = once(overlay, 'exit')
    const ready = await Promise.race([once(overlay.stdout, 'data'), outlineExit])
    assert.equal(String(ready[0]).trim(), 'Outline ready')
  }
  const child = spawn(
    'cargo',
    [
      'test',
      '--manifest-path',
      'src-tauri/Cargo.toml',
      'disposable_window',
      '--',
      '--ignored',
      '--nocapture',
    ],
    { env: { ...process.env, TEACHDESK_TEST_PID: String(server.process().pid) }, stdio: 'inherit' },
  )
  const [code] = await once(child, 'exit')
  assert.equal(code, 0)
  const observed = await page.evaluate(() => ({
    ...window.checks,
    value: document.querySelector('input').value,
  }))
  console.log(observed)
  assert.ok(
    (process.platform === 'win32' || observed.button) &&
      observed.click &&
      observed.tab &&
      observed.wheel &&
      observed.value === 'TeachDesk',
  )
} finally {
  await server.close()
  if (outlineExit) assert.deepEqual(await outlineExit, [0, null])
}
