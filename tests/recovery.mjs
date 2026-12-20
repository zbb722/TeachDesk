// Real React loop, SQLite ledger and fixture UI. Only the Tauri transport and OS input are replaced.
// Run with a local Vite server. --flash uses the opt-in Rust fixture planner instead of scripted decisions.
import { chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { project } from '../src/core.ts'
import { cases, planner, left, width, height, target, observe, dispatch } from './lab.mjs'

function openStore(dir) {
  const child = spawn(
    'cargo',
    ['test', '--manifest-path', 'src-tauri/Cargo.toml', 'fixture_store', '--', '--ignored', '--nocapture'],
    {
      env: { ...process.env, TEACHDESK_TEST_DIR: dir },
      stdio: ['pipe', 'pipe', 'inherit'],
    },
  )
  const ended = once(child, 'close')
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  let queue = Promise.resolve()
  return {
    send(cmd, args = {}) {
      const request = queue.then(async () => {
        child.stdin.write(JSON.stringify({ cmd, ...args }) + '\n')
        for (;;) {
          const { done, value } = await lines.next()
          if (done) throw Error('SQLite fixture exited')
          if (!value.startsWith('STORE ')) continue
          const result = JSON.parse(value.slice(6))
          if (result.Err) throw Error(result.Err)
          return result.Ok
        }
      })
      queue = request.catch(() => {})
      return request
    },
    async close() {
      await queue
      child.stdin.end()
      assert.equal((await ended)[0], 0)
    },
  }
}

async function scripted(page, payload, portal, inject) {
  const title = await page.title()
  const done = await page
    .locator(portal ? '#instance' : '#result')
    .innerText({ timeout: 50 })
    .catch(() => '')
  const progress = {
    stages: [
      { goal: portal ? '进入实例详情' : '导出模型', status: done ? 'done' : 'active', evidence: title },
    ],
    current: 0,
  }
  if (payload.verifyOnly && inject) return { action: { kind: 'key', key: 'return' }, reason: '再次提交' }
  if (done) return { done, progress }
  if (payload.verifyOnly) return { verified: title, progress }
  const reason = '测试步骤'
  const button = (name) => ({ action: { kind: 'button', name }, reason, progress, checkpoint: name })
  if (portal) {
    if (await page.getByText(/正在跳转/).isVisible()) return { wait: '正在跳转', progress }
    if (await page.locator('#menu').isVisible()) return button('高性能平台')
    return button(
      await page
        .locator('#content .primary')
        .innerText({ timeout: 100 })
        .catch(() => '学校 ▾'),
    )
  }
  for (const [id, text] of Object.entries({ length: '120', width: '80', depth: '12', diameter: '20' })) {
    const field = page.locator('#' + id)
    if (!(await field.isVisible()) || (await field.inputValue())) continue
    const r = await field.boundingBox()
    return {
      actions: [
        {
          kind: 'click',
          x: Math.round(((r.x + r.width / 2) * 999) / width),
          y: Math.round(((r.y + r.height / 2) * 999) / height),
        },
        { kind: 'type', text },
      ],
      reason,
      progress,
    }
  }
  if (await page.locator('dialog').isVisible()) return button('切除贯穿')
  if (await page.locator('#add').isDisabled()) return button('拉伸成型')
  return button((await page.locator('#solid circle').getAttribute('r')) === '10' ? '导出 STEP' : '居中通孔')
}

const browser = await chromium.launch({ channel: 'chrome', headless: true })
const model = process.argv.includes('--flash') ? planner() : null
async function scenario(name) {
  const portal = name === 'portal-long'
  const global = !model && !portal
  let bound = false,
    terminalCut = false
  const [task, selector, expected] = cases[name]
  const dir = mkdtempSync(join(tmpdir(), 'teachdesk-recovery-'))
  const page = await browser.newPage({ viewport: { width, height }, offline: true, acceptDownloads: false })
  const p = { ...project('测试'), standalone: true, allowed: target.bundle }
  let db = openStore(dir),
    app,
    crash = false,
    inject = !model && !portal,
    error,
    finished = false,
    claims = 0
  let before,
    firstResume,
    confirmed = false,
    interrupted = false,
    count = 0,
    calls = 0,
    firstAction
  const clicks = () => page.evaluate(() => window.clicked)
  const load = () => db.send('task_load', { project: p.id })
  async function runApp() {
    bound = false
    app = await browser.newPage({ viewport: { width: 1140, height: 770 } })
    app.setDefaultTimeout(5000)
    app.on('pageerror', (e) => {
      error = e
    })
    let image,
      id = 0
    await app.exposeFunction('bridge', async (cmd, a = {}) => {
      try {
        if (cmd === 'load') return { doc: await db.send('load'), key: true, shortcuts: true, dsh: true }
        if (cmd === 'save' || cmd.startsWith('task_')) {
          if (cmd === 'task_clear' && portal && !model && !terminalCut) {
            terminalCut = true
            return new Promise(() => {}) // crash after history was saved, before terminal cleanup
          }
          if (cmd === 'task_claim') claims++
          if (cmd === 'task_review') assert.equal(a.observationId, String(id))
          const result = await db.send(cmd, a)
          if (cmd === 'task_clear') finished = true
          if (cmd === 'task_update' && a.status === 'needs_verify') interrupted = true
          return result
        }
        if (cmd === 'windows') return [target]
        if (cmd === 'live_control') return { ticket: crash ? 2 : 1, registered: true }
        if (cmd === 'desktop') {
          if (a.op === 'connect' || a.op === 'connect_global') {
            assert.equal(a.op, global ? 'connect_global' : 'connect')
            if (crash || !global) assert.deepEqual(a.target, target)
            bound = !!a.target
          }
          if (a.op === 'observe') {
            image = bound ? await observe(page) : { mimeType: 'text/plain', data: 'No window' }
            return {
              unbound: !bound,
              observationId: String(++id),
              viewStamp: String(id),
              mimeType: image.mimeType,
            }
          }
          if (a.op === 'check_ready') return { ready: true, foreground: true, surfaceChanged: false }
          if (a.op !== 'execute') return true
          if (crash) assert.ok(confirmed && portal, 'unconfirmed or repeated input after restart')
          await db.send('begin', { ...a, action: undefined, kind: a.action.kind })
          count++
          assert.deepEqual(a.target, global ? null : target)
          if (a.action.kind === 'switch') {
            assert.ok(global && !crash && !bound)
            bound = true
          } else {
            assert.ok(bound)
            await dispatch(page, a.action)
          }
          const labels = await clicks()
          if (crash) firstAction ??= labels.at(-1)
          const cut = !crash && (portal ? labels.at(-1) === '交互开发' : labels.at(-1) === '导出 STEP')
          if (cut) {
            if (portal) await db.send('finish', { target })
            before = count
            crash = true
            return new Promise(() => {}) // No reply, the WebView is destroyed.
          }
          return { dispatched: true, target, ...(await db.send('finish', { target })) }
        }
        if (cmd === 'plan') {
          assert.equal(a.observationId, String(id))
          const payload = JSON.parse(a.payload)
          assert.equal(payload.task, task)
          assert.equal(payload.actionsRemaining, 32 - count)
          assert.equal(!!payload.globalMode, global)
          if (!bound) {
            assert.ok(global && !crash)
            return JSON.stringify({ action: { kind: 'switch', app: target.name }, reason: '选择模拟窗口' })
          }
          if (crash && !firstResume) {
            firstResume = payload
            assert.equal(payload.verifyOnly, true)
            assert.equal(payload.resumeContext.resumed, true)
            assert.ok(payload.resumeContext.pendingEffect)
            assert.ok(payload.taskProgress?.stages.length, 'missing progress')
            assert.deepEqual(payload.completed, [])
          }
          calls++
          if (calls > 36) throw Error('planner loop')
          const useFlash = model && (!process.argv.includes('--flash-resume-only') || crash)
          const raw = useFlash
            ? await model.ask(payload, image)
            : JSON.stringify(await scripted(page, payload, portal, inject))
          const result = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1))
          console.log(
            name,
            calls,
            count,
            Object.keys(result).join(','),
            result.reason || result.verified || result.blocked || result.done || '',
          )
          return raw
        }
        return 1
      } catch (e) {
        error = e
        throw e
      }
    })
    await app.addInitScript(() => {
      window.isTauri = true
      localStorage.setItem('teachdesk.autorun', '1')
      window.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
        transformCallback: () => 1,
        invoke: (cmd, a) => window.bridge(cmd, a),
      }
    })
    await app.goto('http://127.0.0.1:5173/')
    await app.getByLabel('输入任务', { exact: true }).waitFor()
  }
  const until = async (predicate) => {
    const start = Date.now()
    while (!(await predicate())) {
      if (error) throw error
      if (Date.now() - start > (model ? 200000 : 16000) || finished || (interrupted && !inject))
        throw Error('Unexpected UI state: ' + (await app.locator('body').innerText()).slice(-260))
      await app.waitForTimeout(50)
    }
    if (error) throw error
  }
  try {
    await page.goto(
      new URL('./fixtures/' + (portal ? 'portal.html?extended' : 'cad.html'), import.meta.url).href,
    )
    await page.evaluate(() => {
      window.clicked = []
      document.addEventListener(
        'click',
        (e) => {
          if (e.target.tagName === 'BUTTON') window.clicked.push(e.target.textContent.trim())
        },
        true,
      )
    })
    await db.send('save', { doc: JSON.stringify({ current: p.id, projects: [p] }) })
    await runApp()
    if (!global) {
      await app.locator('.target-trigger').click()
      await app.getByRole('button', { name: target.name, exact: true }).click()
      await app.locator('.target-trigger .on').waitFor()
    }
    await app.getByLabel('输入任务', { exact: true }).fill(task)
    await app.getByTitle('开始任务', { exact: true }).click()
    await until(() => crash)
    await app.close()
    await db.close()
    db = openStore(dir)
    const record = await load()
    assert.equal(record.body.pending.state, portal ? 'dispatched' : 'prepared')
    assert.equal(record.body.actionCount, portal ? before : before - 1)
    assert.doesNotMatch(JSON.stringify(record.body), /observationId|ticket|data:image|"text":|"x":/)
    if (portal && !model) assert.equal(before, 11)
    const requestsBeforeRestart = calls
    await runApp()
    const resume = app.getByRole('button', { name: '继续任务', exact: true })
    await resume.waitFor()
    assert.equal(claims, 0)
    assert.equal(calls, requestsBeforeRestart)
    assert.equal(count, before)
    await resume.evaluate((el) => {
      el.click()
      el.click()
    })
    if (inject) {
      await until(() => interrupted)
      await resume.waitFor()
      assert.equal((await load()).status, 'needs_verify')
      assert.equal(count, before)
      assert.equal(claims, 1)
      inject = false
      interrupted = false
      await resume.click()
    }
    if (portal) {
      const confirm = app.getByRole('button', { name: /^确认(执行)?$/ }).first()
      await until(() => confirm.isVisible())
      assert.equal(count, before)
      confirmed = true
      await confirm.click()
    }
    await until(() => finished || terminalCut)
    if (terminalCut) {
      const prior = calls
      await app.close()
      await db.close()
      db = openStore(dir)
      assert.equal((await load()).status, 'completed')
      await runApp()
      await until(() => finished)
      assert.equal(calls, prior)
    }
    assert.equal(claims, portal || model ? 1 : 2)
    assert.equal(await load(), null)
    const turns = JSON.parse(await db.send('load')).projects[0].threads.flatMap((t) => t.turns)
    assert.equal(turns.length, 1)
    assert.equal(turns[0].status, 'done')
    assert.equal(turns[0].id, record.body.turnId)
    assert.equal(turns[0].actionCount, count)
    const labels = await clicks()
    assert.ok((await page.locator(selector).innerText()).includes(expected))
    if (portal) {
      assert.equal(await page.title(), '网格分析 · 实例详情')
      assert.equal(labels.filter((s) => s === '登录').length, 2)
      assert.equal(firstAction, '运行中')
      assert.ok(count > 12)
    } else {
      assert.equal(labels.filter((s) => s === '导出 STEP').length, 1)
      assert.equal(await page.locator('#solid circle').getAttribute('r'), '10')
      assert.equal(before, count)
    }
    console.log('PASS', name, {
      before,
      count,
      calls,
      firstAction,
      turns: turns.length,
      labels,
      waits: record.body.waitCount,
    })
  } finally {
    await app?.close()
    await db.close()
    await page.close()
    rmSync(dir, { recursive: true, force: true })
  }
}
try {
  for (const name of ['portal-long', 'cad']) {
    if (process.argv.includes('--cad') && name !== 'cad') continue
    if (process.argv.includes('--portal') && name !== 'portal-long') continue
    if (!left) throw Error('Request cap reached before completing all scenarios')
    await scenario(name)
  }
} finally {
  model?.close()
  await browser.close()
}
