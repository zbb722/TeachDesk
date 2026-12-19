// Opt-in real browser test. Isolated profile, offline document, no credentials.
import { chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import assert from 'node:assert/strict'

const channel = process.env.TEACHDESK_BROWSER ?? 'msedge'
assert.ok(['chrome', 'msedge'].includes(channel))
const dir = mkdtempSync(join(tmpdir(), 'teachdesk-transition-'))
const server = await chromium.launchServer({
  channel,
  headless: false,
  args: ['--window-size=1000,740', '--disable-background-networking', '--force-renderer-accessibility'],
})
try {
  const browser = await chromium.connect(server.wsEndpoint())
  const page = await browser.newPage({ viewport: null, offline: true })
  await page.setContent(`<title>TeachDesk offline</title>
    <style>body {display:grid;place-items:center;height:100vh;margin:0;font:32px system-ui}</style>
    <main>Favorites</main><script>
    window.actions = []
    document.addEventListener('click', () => {
      const label = document.querySelector('main')
      actions.push(label.textContent)
      label.textContent = location.hash = ['School sign-in','Platform','Development center'][actions.length-1] || 'Unexpected'
    })
    </script>`)
  await page.bringToFront()
  const child = spawn(
    'cargo',
    [
      'test',
      '--manifest-path',
      'src-tauri/Cargo.toml',
      'disposable_transition',
      '--',
      '--ignored',
      '--nocapture',
    ],
    {
      env: { ...process.env, TEACHDESK_TEST_PID: String(server.process().pid), TEACHDESK_SYNC: dir },
      stdio: ['ignore', 'pipe', 'inherit'],
    },
  )
  const exited = once(child, 'exit')
  let popup
  for await (const line of createInterface({ input: child.stdout })) {
    console.log(line)
    const key = line.match(/^sync (\d)-(open|close|navigate|done)$/)?.[0]
    if (!key) continue
    if (key.endsWith('open')) {
      await page.evaluate(() => {
        window.actions = []
        document.querySelector('main').textContent = 'Favorites'
      })
      const opened = page.waitForEvent('popup', { timeout: 5000 })
      await page.evaluate(() => {
        window.open('about:blank', 'favorite', 'popup,width=300,height=190,left=180,top=200')
      })
      popup = await opened
      await popup.setContent('<title>Favorite</title><p>School / Platform</p>')
      const cdp = await popup.context().newCDPSession(popup)
      const { windowId } = await cdp.send('Browser.getWindowForTarget')
      await cdp.send('Browser.setWindowBounds', {
        windowId,
        bounds: { width: 380, height: 280, left: 180, top: 200 },
      })
      await cdp.detach()
      await popup.bringToFront()
    } else if (key.endsWith('close')) {
      await popup.close()
      await page.evaluate(() => {
        document.querySelector('main').textContent = 'Platform login'
      })
      await page.bringToFront()
    } else if (key.endsWith('navigate')) {
      await page.evaluate((title) => {
        document.title = title
      }, key)
    } else {
      assert.equal(await page.locator('main').textContent(), 'Development center')
      assert.deepEqual(await page.evaluate(() => window.actions), [
        'Platform login',
        'School sign-in',
        'Platform',
      ])
    }
    writeFileSync(join(dir, key), '')
  }
  assert.equal((await exited)[0], 0)
} finally {
  await server.close()
  rmSync(dir, { recursive: true, force: true })
}
