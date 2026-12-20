// Playwright creates an offline page and reads the result. Only DSH sends input.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'

assert.equal(process.platform, 'darwin')
const editor = process.argv.includes('--editor')
const marker = 'TeachDesk-' + randomUUID() + (editor ? '.csv' : '')
const dir = mkdtempSync(join(tmpdir(), 'teachdesk-engineering-'))
async function exercise(pid) {
  const child = spawn(
    'cargo',
    [
      'test',
      '--manifest-path',
      'src-tauri/Cargo.toml',
      'disposable_professional',
      '--',
      '--ignored',
      '--nocapture',
    ],
    {
      env: { ...process.env, TEACHDESK_TEST_PID: String(pid), TEACHDESK_MARKER: marker, TEACHDESK_SYNC: dir },
      stdio: 'inherit',
    },
  )
  assert.equal((await once(child, 'exit'))[0], 0)
}

async function engineering() {
  const server = await chromium.launchServer({
    channel: 'msedge',
    headless: false,
    args: ['--window-size=1200,840', '--disable-background-networking', '--force-renderer-accessibility'],
  })
  try {
    const browser = await chromium.connect(server.wsEndpoint())
    const page = await browser.newPage({ viewport: null, offline: true })
    await page.setContent(readFileSync(new URL('./fixtures/engineering.html', import.meta.url), 'utf8'))
    await page.evaluate((title) => {
      document.title = title
    }, marker)
    await page.bringToFront()
    await exercise(server.process().pid)
    await page.locator('#report[open]').waitFor({ timeout: 3000 })
    assert.deepEqual(
      await page.locator('#cases b').allTextContents(),
      Array.from({ length: 8 }, (_, i) => (i + 1) * 100 + ' N'),
    )
    assert.equal(await page.locator('#details').textContent(), '铝合金 · 细网格 · 8 组工况')
    assert.equal(await page.locator('#value').textContent(), '模拟位移峰值 1.143 mm')
    console.log('Verified all 8 loads, material, mesh, and report')
    if (process.env.TEACHDESK_SCREENSHOT) await page.screenshot({ path: process.env.TEACHDESK_SCREENSHOT })
  } finally {
    await server.close()
  }
}

async function csv() {
  const profile = join(dir, 'profile')
  const file = join(dir, marker)
  mkdirSync(join(profile, 'User'), { recursive: true })
  writeFileSync(file, '')
  writeFileSync(
    join(profile, 'User', 'settings.json'),
    JSON.stringify({
      'files.autoSave': 'afterDelay',
      'files.autoSaveDelay': 300,
      'workbench.startupEditor': 'none',
      'workbench.editor.enablePreview': false,
      'editor.accessibilitySupport': 'on',
      'editor.quickSuggestions': false,
      'editor.wordBasedSuggestions': 'off',
      'window.title': '${activeEditorShort}',
      'git.enabled': false,
      'telemetry.telemetryLevel': 'off',
      'update.mode': 'none',
    }),
  )
  const code = spawn(
    '/Applications/Visual Studio Code.app/Contents/MacOS/Code',
    [
      '--user-data-dir=' + profile,
      '--extensions-dir=' + join(dir, 'extensions'),
      '--disable-extensions',
      '--new-window',
      '--skip-welcome',
      '--skip-release-notes',
      '--disable-updates',
      file,
    ],
    { stdio: 'ignore' },
  )
  const exit = once(code, 'exit')
  try {
    await once(code, 'spawn')
    await delay(4000)
    assert.equal(code.exitCode, null)
    await exercise(code.pid)
    await delay(1200)
    assert.deepEqual(readFileSync(file, 'utf8').trim().split(/\r?\n/), [
      'case,force_N',
      ...Array.from({ length: 12 }, (_, i) => 'LC-' + String(i + 1).padStart(2, '0') + ',' + (i + 1) * 100),
    ])
    console.log('Verified CSV header and 12 load cases on disk')
  } finally {
    if (code.pid && code.exitCode === null) code.kill('SIGTERM')
    await exit
  }
}
try {
  await (editor ? csv() : engineering())
} finally {
  rmSync(dir, { recursive: true, force: true })
}
