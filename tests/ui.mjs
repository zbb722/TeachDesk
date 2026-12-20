// UI state-machine test using a simulated IPC bridge. No system input or network inference.
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync } from 'node:fs'
mkdirSync('.local', { recursive: true })
function mockTasks() {
  window.taskCommand = (cmd, a) => {
    if (cmd === 'task_load') return null
    if (cmd === 'task_clear') return true
    return {
      projectId: a.project,
      runId: a.runId,
      revision: (a.revision ?? 0) + 1,
      status: a.status ?? 'running',
      body: a.body ? JSON.parse(a.body) : {},
    }
  }
}
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--disable-background-networking'],
})
async function testPage() {
  const built = process.argv.includes('--offline')
  const page = await browser.newPage({
    viewport: { width: 1140, height: 770 },
    offline: built,
    serviceWorkers: 'block',
    acceptDownloads: false,
  })
  if (built) {
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url())
      if (url.origin !== 'http://127.0.0.1:5173') return route.abort()
      const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1)
      if (name !== 'index.html' && !/^assets\/[\w-]+\.(js|css)$/.test(name)) return route.abort()
      const contentType = name.endsWith('.js')
        ? 'application/javascript'
        : name.endsWith('.css')
          ? 'text/css'
          : 'text/html; charset=utf-8'
      return route.fulfill({ body: readFileSync(new URL('../dist/' + name, import.meta.url)), contentType })
    })
  }
  await page.addInitScript(mockTasks)
  page.setDefaultTimeout(4500)
  return page
}
try {
  const page = await testPage()
  const errors = []
  page.on('pageerror', (e) => {
    console.error(e)
    errors.push(e)
  })
  await page.addInitScript(() => {
    const windows = location.search === '?windows'
    Object.defineProperty(navigator, 'userAgent', { value: windows ? 'Windows NT 10.0' : 'Macintosh' })
    window.isTauri = true
    window.dispatched = []
    window.plans = []
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
      transformCallback: () => 1,
      invoke: async (cmd, args) => {
        if (cmd.startsWith('task_')) return window.taskCommand(cmd, args)
        switch (cmd) {
          case 'load':
            return {
              doc: localStorage.getItem('mockWorkspace') || '',
              shortcuts: true,
              dsh: true,
              key: false,
            }
          case 'save':
            window.saved = args.doc
            localStorage.setItem('mockWorkspace', args.doc)
            return
          case 'live_control':
            return { ticket: 1, registered: true }
          case 'set_compact_mode':
          case 'set_highlight':
          case 'plugin:event|listen':
            return 1
          case 'windows':
            return [{ name: '测试窗口', id: 32, pid: 33, bundle: 'app.test', width: 920, height: 680 }]
          case 'set_key':
            return !!args.value
          case 'desktop':
            if (args.op === 'check') return { accessibility: true, screenRecording: true }
            if (args.op === 'buttons')
              return [
                { name: '应用筛选', rect: [110, 430, 100, 65] },
                { name: '未选中按钮', rect: [0, 0, 10, 10] },
              ]
            if (args.op === 'observe')
              return { observationId: 'shot', mimeType: 'text/plain', data: '测试控件' }
            if (args.op === 'check_ready') return { ready: true, foreground: true, surfaceChanged: false }
            if (args.op === 'execute') {
              window.dispatched.push(args.action)
              return { dispatched: true }
            }
            return true
          case 'record':
            return args.op === 'start' ? [] : [{ kind: 'click', x: 123, y: 456 }]
          case 'plan':
            window.plans.push(JSON.parse(args.payload))
            return JSON.stringify(
              window.plans.length === 1
                ? { action: { kind: 'key', key: 'tab' }, reason: '移动焦点' }
                : { done: '焦点已变化' },
            )
          case 'cancel':
            return
          default:
            throw Error(cmd)
        }
      },
    }
  })
  await page.goto('http://127.0.0.1:5173')
  const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
  const see = (s) => page.getByText(s).first().waitFor()
  const picture = async (name) => {
    await page.waitForTimeout(180)
    assert.ok(await page.locator('main').evaluate((el) => el.scrollWidth <= el.clientWidth), name)
    await page.screenshot({ path: '.local/' + name + '.png' })
  }
  const go = async (name) => {
    await click('展开侧边栏')
    await click(name)
  }
  const connect = async (grant = false) => {
    await page.locator('.target-trigger').click()
    await click('测试窗口')
    if (grant) await click('授权此应用')
    await page.locator('.target-trigger .on').waitFor()
  }
  await page.getByLabel('输入任务', { exact: true }).waitFor()
  await picture('run-clean')
  assert.ok(!/版本|alpha|v[0-9]|工作台|连接准备|逐步审批/.test(await page.locator('body').innerText()))
  await page.setViewportSize({ width: 850, height: 600 })
  await picture('narrow-clean')
  await page.setViewportSize({ width: 1140, height: 770 })
  await go('设置')
  const key = async () => {
    await page.getByLabel('API Key').fill('test-session-only')
    await click('保存')
    await see('清除')
  }
  await key()
  await page.getByLabel('知识库', { exact: true }).fill('移动焦点用 Tab\n无关条目')
  await page.getByLabel(/允许 DeepSeek/).uncheck()
  await go('新任务')
  await connect(true)
  await go('示范')
  await click('开始录制')
  await click('结束录制')
  await see('点击「应用筛选」')
  const hint = page.getByRole('checkbox', { name: '按名称定位「应用筛选」' })
  assert.equal(await hint.isChecked(), false)
  await hint.check()
  assert.ok(!(await page.evaluate(() => window.saved.includes('应用筛选'))))
  await click('手动添加')
  await page.getByLabel('操作类型').selectOption('type')
  await page.getByLabel('输入内容').fill('{{标题}}')
  await click('补充一步')
  await page
    .locator('[role=status]')
    .click()
    .catch(() => {})
  await picture('teach-clean')
  await click('生成技能草稿')
  await see('步骤 2')
  await picture('editor-clean')
  assert.equal(await page.getByLabel('按钮名称').inputValue(), '应用筛选')
  await page.waitForFunction(() => JSON.parse(window.saved).projects[0].skills[0]?.approved === false)
  await page.reload()
  await connect()
  await go('技能')
  await see('待审核')
  await click('审核')
  assert.equal(await page.getByLabel('按钮名称').inputValue(), '应用筛选')
  await click('审核并启用')
  await click('运行')
  await page.getByPlaceholder('输入参数').fill('演示标题')
  await click('预览步骤')
  await page
    .locator('[role=status]')
    .click({ timeout: 400 })
    .catch(() => {})
  await click('暂停')
  assert.ok(await page.getByRole('button', { name: '确认', exact: true }).isDisabled())
  await click('继续')
  assert.equal(await page.evaluate(() => window.dispatched.length), 0)
  await click('确认')
  await see('第 2 步')
  await click('确认')
  await see('已派发 2 步')
  await go('设置')
  await key()
  await go('新任务')
  async function submit() {
    await page.getByLabel('输入任务', { exact: true }).fill('移动焦点')
    await page.getByTitle('开始任务', { exact: true }).click()
  }
  await page.getByLabel('输入任务', { exact: true }).fill('移动焦点')
  assert.ok(await page.getByTitle('开始任务', { exact: true }).isDisabled())
  assert.equal(await page.evaluate(() => window.plans.length), 0)
  await go('设置')
  await page.getByLabel(/允许 DeepSeek/).check()
  await go('新任务')
  await submit()
  await click('确认')
  await see('焦点已变化')
  const { saved, dispatched, plans } = await page.evaluate(() => ({ saved, dispatched, plans }))
  assert.deepEqual(dispatched, [
    { kind: 'button', name: '应用筛选' },
    { kind: 'type', text: '演示标题' },
    { kind: 'key', key: 'tab' },
  ])
  assert.deepEqual(plans[0].knowledge, ['移动焦点用 Tab'])
  assert.equal(plans[1].completed.length, 1)
  for (const secret of ['test-session-only', '测试控件', '未选中按钮']) assert.ok(!saved.includes(secret))
  await page.goto('http://127.0.0.1:5173/?windows')
  await go('设置')
  await click('检查权限')
  await see('窗口截图 已开启')
  assert.equal(await page.getByText('定位授权程序').count(), 0)
  await connect()
  await go('示范')
  await click('开始录制')
  await click('结束录制')
  await see('点击界面位置')
  assert.equal(await page.getByText(/按名称定位/).count(), 0)
  await click('手动添加')
  assert.equal(await page.locator('option[value="button"]').count(), 0)
  await picture('windows-teach')
  assert.deepEqual(errors, [])
  console.log('UI passed: teaching, review, replay, cloud consent and cancellation (mock IPC)')
  const expected = {
    normal: ['done', ['switch', 'click', 'type', 'tab', 'type', 'return']],
    'no-storage': ['error', []],
    contradiction: ['interrupted', ['switch']],
    malformed: ['interrupted', ['switch']],
    'confirmed-done': ['done', ['switch']],
    focus: ['interrupted', ['switch', 'click']],
    budget: ['stopped', ['switch', ...Array(31).fill('tab')]],
    'budget-done': ['done', ['switch', ...Array(31).fill('tab')]],
    'budget-batch': ['stopped', ['switch', ...Array(30).fill('tab')]],
    'no-progress': ['stopped', ['switch', 'click', 'click']],
    'same-position': ['done', ['switch', 'click', 'click', 'click']],
    'wait-loading': ['done', ['switch', 'click']],
    'wait-limit': ['stopped', ['switch']],
    'stop-wait': ['stopped', ['switch']],
    'past-twelve': ['done', ['switch', ...Array(11).fill('tab'), 'click']],
    checkpoint: ['done', ['switch', 'return']],
    failures: ['done', ['switch', 'click', 'click', 'click']],
    stale: ['done', ['switch', 'tab']],
    unknown: ['done', ['switch', 'tab']],
    churn: ['interrupted', ['switch']],
    'stop-replan': ['stopped', ['switch']],
    'stale-skill': ['error', ['switch']],
    'popup-skill': ['error', ['switch']],
    'stop-skill': ['stopped', ['switch']],
    'reject-skill': ['error', ['switch']],
    hold: ['done', ['switch', 'click', 'tab']],
    latch: ['done', ['switch', 'click', 'tab']],
    'cancel-hold': ['stopped', ['switch', 'click']],
    'early-release': ['done', ['switch', 'click', 'tab']],
    'late-plan': ['done', ['switch', 'tab']],
    'first-skill': ['done', ['switch', 'click', 'type']],
    'long-skill': ['done', ['switch', ...Array(100).fill('tab')]],
    'changed-check-skill': ['error', ['switch', 'click']],
    'verified-skill': ['done', ['switch', 'click', 'type']],
    'ambiguous-skill': ['error', ['switch', 'click']],
    'global-app-skill': ['done', ['switch', 'click', 'type']],
    supplement: ['done', ['switch', 'click', 'tab']],
    'in-flight': ['done', ['switch', 'click', 'tab']],
    'hud-skill': ['done', ['switch', 'click', 'type']],
    'hud-task': ['done', ['switch', 'click', 'type']],
    'supplement-stop': ['stopped', ['switch', 'click']],
  }
  for (const [scenario, [status, ops]] of Object.entries(expected)) {
    const page = await testPage()
    try {
      await page.addInitScript((test) => {
        window.isTauri = true
        localStorage.setItem('teachdesk.autorun', '1')
        const state = (window.probe = { plans: [], checks: 0, ops: [], observed: 0 })
        const app = { id: 25, pid: 27, name: 'Sample', bundle: 'example', width: 900, height: 600 }
        const sw = { kind: 'switch', app: 'Sample' },
          click = { kind: 'click', x: 310, y: 210 },
          type = { kind: 'type', text: 'Demo' },
          key = { kind: 'key', key: 'tab' },
          enter = { kind: 'key', key: 'return' }
        const skill = {
          id: 's1',
          name: 'Demo',
          note: '',
          bundle: ['global-app-skill', 'long-skill'].includes(test) ? 'example' : '*',
          approved: true,
          semanticSteps:
            test === 'changed-check-skill' || test === 'verified-skill' || test === 'ambiguous-skill'
              ? [{}, { verifyButton: '完成' }, { verifyButton: '完成' }]
              : undefined,
          versions: [
            test === 'long-skill'
              ? Array(100).fill(key)
              : test === 'global-app-skill'
                ? [click, type]
                : [sw, click, type],
          ],
        }
        const p = {
          id: 'p1',
          learning: test !== 'latch',
          name: '通用',
          standalone: true,
          prompt: '',
          history: [],
          knowledge: '',
          allowed: '',
          skills: [skill],
          threads: [],
        }
        window.__TAURI_INTERNALS__ = {
          metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
          transformCallback: (cb) => cb,
          invoke: async (cmd, a) => {
            if (test === 'no-storage' && cmd === 'task_create') throw Error('磁盘写入失败')
            if (cmd.startsWith('task_')) return window.taskCommand(cmd, a)
            if (cmd === 'plugin:event|listen' && a.event === 'hud-toggle') {
              state.toggle = () => a.handler({ payload: null })
              return 2
            }
            if (cmd === 'plugin:event|listen' && a.event === 'live-teach') {
              state.signal = (pressed, keyboard = true) =>
                a.handler({ payload: { ticket: 1, pressed, keyboard } })
              return 1
            }
            if (cmd === 'live_control') {
              if (a.op === 'arm') return { ticket: 1, registered: test !== 'latch' }
              if (a.op === 'press') state.signal(true, false)
              if (a.op === 'ready') {
                if (!state.waited) {
                  state.waited = true
                  return { pending: true }
                }
                return { target: app, recording: true }
              }
              if (a.op === 'finish') {
                state.finished = true
                return { ticket: 3, steps: [click] }
              }
              if (a.op === 'pause_for_input') {
                state.pausedForInput = true
                return { pending: !!state.dispatching }
              }
              if (a.op === 'resume_from_input') {
                state.resumedFromInput = true
                return { ticket: 4 }
              }
              if (a.op === 'disarm') state.disarmed = true
              return
            }
            if (cmd === 'load')
              return {
                doc: JSON.stringify({ current: p.id, projects: [p] }),
                key: true,
                dsh: true,
                shortcuts: true,
              }
            if (cmd === 'windows') return [app]
            if (cmd === 'desktop') {
              if (a.op === 'observe') {
                state.observed++
                state.highlighted = a.highlight
                return {
                  observationId: 'image',
                  viewStamp: test === 'no-progress' ? 'same' : String(state.observed),
                  mimeType: 'image/webp',
                }
              }
              if (a.op === 'buttons')
                return Array.from({ length: test === 'ambiguous-skill' ? 2 : 1 }, () => ({ name: '完成' }))
              if (a.op === 'execute') {
                if (state.finished && a.ticket !== 3) throw Error('stale dispatch')
                if (
                  a.action.kind === 'click' &&
                  ['stale', 'unknown', 'churn', 'stop-replan', 'stale-skill'].includes(test)
                ) {
                  state.rejected = (state.rejected ?? 0) + 1
                  if (test === 'stop-replan')
                    setTimeout(
                      () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })),
                      20,
                    )
                  if (test === 'unknown')
                    return { surfaceChanged: true, dispatched: null, outcomeUnknown: true }
                  return { surfaceChanged: true, dispatched: false }
                }
                state.ops.push(a.action.kind === 'key' ? a.action.key : a.action.kind)
                if (test === 'in-flight' && a.action.kind === 'click') {
                  state.dispatching = true
                  state.checking = true
                  await new Promise((resolve) => setTimeout(resolve, 550))
                  state.dispatching = false
                }
                return { dispatched: true, target: app }
              }
              if (a.op === 'check_ready') {
                state.checks++
                if (
                  ['hold', 'latch', 'cancel-hold', 'early-release', 'supplement', 'supplement-stop'].includes(
                    test,
                  )
                ) {
                  state.checking = true
                  await new Promise((resolve) => setTimeout(resolve, 500))
                }
                if (test === 'reject-skill') throw Error('窗口已断开')
                if (test === 'stop-skill') {
                  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
                  await new Promise((resolve) => setTimeout(resolve, 80))
                  throw Error('已停止')
                }
                return {
                  ready: true,
                  foreground: test !== 'focus',
                  surfaceChanged:
                    (test === 'changed-check-skill' && state.checks === 2) ||
                    test === 'popup-skill' ||
                    test === 'failures',
                }
              }
              return true
            }
            if (cmd === 'plan') {
              if (a.project !== 'p1' || a.observationId !== 'image') throw Error('观察 ID 无效')
              state.checkpoint = JSON.parse(a.payload).checkpoint
              state.plans.push(JSON.parse(a.payload).reasoningEffort)
              const n = state.plans.length
              const parsedPayload = JSON.parse(a.payload)
              if (test === 'malformed' && n > 1) return '{broken}'
              if (['contradiction', 'confirmed-done'].includes(test) && n > 1) {
                if (n === 2)
                  return JSON.stringify({
                    done: '已打开',
                    progress: { stages: [{ goal: '导出', status: 'active' }], current: 0 },
                  })
                state.verifyOnly = parsedPayload.verifyOnly
                return JSON.stringify(
                  test === 'contradiction'
                    ? { action: enter, reason: '试图继续提交' }
                    : {
                        done: '已显示导出结果',
                        progress: {
                          stages: [{ goal: '导出', status: 'done', evidence: '导出成功' }],
                          current: 0,
                        },
                      },
                )
              }
              const { surfaceChange, completed, revisions } = parsedPayload
              if (revisions?.length) {
                state.revisions = revisions
                state.atRevision ??= completed.map((s) => s.kind)
              }
              if (surfaceChange) state.recovery = { surfaceChange, completed, observed: state.observed }
              if (test === 'late-plan' && n === 2) {
                state.checking = true
                await new Promise((resolve) => setTimeout(resolve, 500))
              }
              if (['supplement', 'in-flight'].includes(test) && revisions?.length) {
                return JSON.stringify(
                  n === 3 ? { action: key, reason: '按补充要求执行' } : { done: '已按补充要求完成' },
                )
              }
              if (JSON.parse(a.payload).correction) {
                state.correction = JSON.parse(a.payload).correction
                return JSON.stringify({
                  action: key,
                  reason: '继续',
                  lesson: { kind: 'preference', when: '测试演示', how: '选择项目', result: '显示项目' },
                })
              }
              if (state.finished && n > 2) return JSON.stringify({ done: 'ok' })
              let actions
              if (n === 1) actions = [sw]
              else if ((test === 'no-progress' || test === 'same-position') && n < 5) actions = [click]
              else if (test === 'churn') actions = [click, type]
              else if (test === 'unknown' && n === 3) {
                if (!parsedPayload.verifyOnly) throw Error('未启用核对')
                return JSON.stringify({ verified: '出现输入区域' })
              } else if ((test === 'stale' && n === 3) || (test === 'unknown' && n === 4)) actions = [key]
              else if (test.startsWith('budget')) {
                if (parsedPayload.actionsRemaining !== 32 - completed.length) throw Error('预算计算错误')
                if (completed.length < 31) actions = Array(5).fill(key)
                else if (test === 'budget-batch') actions = [click, type]
                else if (completed.length === 31) actions = [key]
                else if (test === 'budget') actions = [click]
                else state.finalCheck = true
              } else if (test === 'past-twelve') {
                if (completed.length < 12) actions = Array(Math.min(5, 12 - completed.length)).fill(key)
                else if (completed.length === 12) actions = [click]
              } else if (test === 'wait-loading' || test === 'wait-limit' || test === 'stop-wait') {
                if (n === 2 || test === 'wait-limit') {
                  if (test === 'stop-wait')
                    setTimeout(
                      () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })),
                      100,
                    )
                  return JSON.stringify({ wait: '页面加载中' })
                }
                if (n === 3 && parsedPayload.waitsRemaining === 3) actions = [click]
              } else if (test === 'failures' && n < 5) actions = [{ ...click, x: n * 100 }, type]
              else if (n === 2)
                actions =
                  test === 'checkpoint'
                    ? [enter, click]
                    : test === 'normal'
                      ? [click, type, key, type, enter]
                      : [click, type]
              return JSON.stringify(
                actions ? { actions, reason: '演示', checkpoint: 'test' } : { done: 'ok' },
              )
            }
            if (cmd === 'set_highlight') state.highlighted = a.visible
            if (cmd === 'cancel') state.cancelled = true
            if (cmd === 'save') state.experiences = JSON.parse(a.doc).projects[0].experiences
            if (cmd === 'save')
              state.turns = JSON.parse(a.doc).projects[0].threads?.[0]?.turns?.map((x) => x.status)
            return true
          },
        }
      }, scenario)
      await page.goto('http://127.0.0.1:5173')
      const click = (name) => page.getByRole('button', { name, exact: true }).first().click()
      if (scenario.startsWith('hud-')) {
        await page.setViewportSize({ width: 396, height: 110 })
        await page.waitForFunction(() => window.probe.toggle)
        await page.evaluate(() => window.probe.toggle())
        const input = page.getByLabel('悬浮任务输入')
        await input.waitFor()
        if (scenario === 'hud-skill') {
          await page.getByLabel('悬浮技能').selectOption('s1')
          await click('发送任务')
          await click('确认')
        } else {
          await input.fill('第一行')
          await input.press('Shift+Enter')
          assert.equal(await input.inputValue(), '第一行\n')
          await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
          assert.equal(await page.evaluate(() => window.probe.plans.length), 0)
          await input.press('Enter')
        }
      } else if (scenario.includes('skill')) {
        if (scenario !== 'first-skill' && scenario !== 'global-app-skill') {
          await page.locator('.target-trigger').click()
          await click('连接全局模式')
          await page.waitForFunction(() => window.probe.observed > 0)
        }
        await click('展开侧边栏')
        await click('技能')
        await click('运行')

        const confirm = page.getByRole('button', { name: '确认', exact: true })
        await confirm.first().click()
      } else {
        await page.getByLabel('输入任务', { exact: true }).fill('演示')
        await page.getByTitle('开始任务', { exact: true }).click()
      }

      if (scenario === 'unknown') {
        await page
          .getByText(/已核对上一步/)
          .first()
          .waitFor()
        assert.deepEqual(await page.evaluate(() => window.probe.ops), ['switch'])
        await click('确认')
      }
      if (['hold', 'latch', 'cancel-hold', 'early-release', 'late-plan'].includes(scenario)) {
        await page.waitForFunction(() => window.probe.checking)
        if (scenario === 'latch') await click('接管')
        else
          await page.evaluate((early) => {
            window.probe.signal(true)
            window.probe.signal(true)
            if (early) window.probe.signal(false)
          }, scenario === 'early-release')
        if (scenario !== 'early-release') {
          await page.getByText('你正在操作', { exact: true }).waitFor()
          await page.waitForTimeout(550)
          assert.ok(!(await page.evaluate(() => window.probe.ops.includes('type'))))
          if (scenario === 'cancel-hold') await click('停止')
          else if (scenario === 'latch') await click('继续执行')
          else await page.evaluate(() => window.probe.signal(false))
        }
      }
      if (['in-flight', 'supplement', 'supplement-stop'].includes(scenario)) {
        await page.waitForFunction(() => window.probe.checking)
        if (scenario === 'in-flight') await page.evaluate(() => window.probe.toggle())
        else await click('补充')
        await page.getByLabel('实时补充要求').waitFor()
        assert.ok(!(await page.evaluate(() => window.probe.dispatching)))
        await page.getByLabel('实时补充要求').fill('改用 Tab 移动焦点')
        if (scenario === 'supplement-stop') await click('停止')
        else await click('应用')
      }
      if (status === 'interrupted') {
        await page.getByRole('button', { name: '继续任务', exact: true }).waitFor()
        const result = await page.evaluate(() => window.probe)
        if (scenario === 'churn') assert.equal(result.rejected, 3)
        if (scenario === 'focus') assert.equal(result.checks, 1)
        if (scenario === 'contradiction') {
          assert.equal(result.plans.length, 3)
          assert.equal(result.verifyOnly, true)
        }
        if (scenario === 'malformed') assert.equal(result.plans.length, 2)
        assert.deepEqual(result.ops, ops)
        assert.ok(!result.turns?.length)
        console.log(scenario, 'passed')
        continue
      }
      await page.waitForFunction(() => window.probe.turns?.length && !window.probe.highlighted, undefined, {
        timeout: scenario === 'long-skill' ? 12000 : 5000,
      })
      if ((await page.evaluate(() => window.probe.finished)) && scenario !== 'latch') {
        assert.ok(!(await page.evaluate(() => window.probe.experiences?.length)))
        await click('确认结果并记住')
        await page.waitForFunction(() => window.probe.experiences?.length)
      }
      const result = await page.evaluate(() => window.probe)
      assert.deepEqual(result.turns, [status], scenario)
      assert.deepEqual(result.ops, ops, scenario)
      if (result.finished) {
        assert.equal(result.correction.events.length, 1)
        assert.ok(result.disarmed)
        if (scenario === 'latch') assert.ok(!result.experiences)
        else assert.equal(result.experiences[0].how, '选择项目')
      }
      if (scenario === 'hold') {
        await click('展开侧边栏')
        await click('技能')
        await click('经验')
        await click('编辑')
        await page.getByLabel('操作经验').fill('选择目标项目')
        await click('保存')
        await page.getByText('选择目标项目').waitFor()
        await click('转为技能')
        await page.getByRole('button', { name: '审核并启用' }).waitFor()
      }
      if (scenario === 'no-storage') assert.equal(result.plans.length, 0)
      if (scenario === 'confirmed-done') {
        assert.equal(result.verifyOnly, true)
        assert.equal(result.plans.length, 3)
      }
      if (scenario === 'budget-done') assert.equal(result.finalCheck, true)
      if (scenario === 'stop-wait') assert.equal(result.plans.length, 2)
      if (scenario === 'wait-limit') assert.equal(result.plans.length, 6)
      if (scenario === 'normal') assert.equal(result.checkpoint, 'test')
      if (scenario === 'failures') {
        assert.deepEqual(result.plans.slice(2, 4), ['low', 'high'])
        assert.equal(result.recovery.surfaceChange, 'batch_interrupted')
        assert.equal(result.recovery.completed.length, 4)
      }
      if (['stale', 'unknown'].includes(scenario)) {
        assert.equal(result.rejected, 1)
        assert.deepEqual(
          result.recovery.completed.map((s) => s.kind),
          ['switch'],
        )
        assert.equal(result.recovery.observed, 3)
        assert.equal(result.recovery.surfaceChange, scenario === 'unknown' ? 'unknown' : 'not_dispatched')
      }
      if (scenario === 'stale-skill' || scenario === 'long-skill') assert.equal(result.plans.length, 0)
      if (scenario === 'stop-replan') assert.equal(result.observed, 2)
      if (scenario === 'first-skill' || scenario === 'global-app-skill') assert.equal(result.observed, 0)
      if (['in-flight', 'supplement'].includes(scenario)) {
        assert.ok(result.pausedForInput && result.resumedFromInput)
        assert.deepEqual(result.atRevision, ['switch', 'click'])
        assert.deepEqual(result.revisions, ['改用 Tab 移动焦点'])
      }
      if (scenario === 'stop-skill') assert.ok(result.cancelled)
      console.log(scenario, 'passed')
    } finally {
      await page.close()
    }
  }
} finally {
  await browser.close()
}
