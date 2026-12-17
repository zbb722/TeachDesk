// UI state-machine test using a simulated IPC bridge. No system input or network inference.
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
mkdirSync('.local', { recursive: true })
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1140, height: 770 } })
  const errors = []
  page.on('pageerror', (e) => {
    console.error(e)
    errors.push(e)
  })
  page.setDefaultTimeout(4500)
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
            if (args.op === 'observe') return { mimeType: 'text/plain', data: '测试控件' }
            if (args.op === 'execute') window.dispatched.push(args.action)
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
  await see('新任务')
  await picture('run-clean')
  assert.equal(await page.locator('aside img').count(), 0)
  assert.ok(!/版本|alpha|v[0-9]|工作台|连接准备|逐步审批/.test(await page.locator('body').innerText()))
  await page.setViewportSize({ width: 850, height: 600 })
  await picture('narrow-clean')
  await page.setViewportSize({ width: 1140, height: 770 })
  await click('示范教学')
  await picture('teach-empty')
  await click('技能库')
  await picture('studio-empty')
  await click('运行任务')
  await click('填写密钥')
  await picture('settings-clean')
  await page.getByPlaceholder('DeepSeek API Key').fill('test-session-only')
  await click('本次使用')
  await page.getByLabel('知识库', { exact: true }).fill('移动焦点用 Tab\n无关条目')
  await see('已填写')
  await click('运行任务')
  await page.getByLabel('目标窗口').selectOption('32')
  await click('授权此应用')
  await click('连接 DSH')
  await see('测试控件')
  await click('示范教学')
  await click('开始录制')
  await click('结束录制')
  await see('点击 (123, 456)')
  const hint = page.getByRole('checkbox', { name: '改用按钮「应用筛选」' })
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
  await page.getByLabel('目标窗口').selectOption('32')
  await click('连接 DSH')
  await see('测试控件')
  await click('填写密钥')
  await page.getByPlaceholder('DeepSeek API Key').fill('test-session-only')
  await click('本次使用')
  await see('已填写')
  await page.locator('aside .nav').filter({ hasText: '技能库' }).click()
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
  await picture('approve-clean')
  assert.equal(await page.getByLabel('输入任务').count(), 0)
  await click('暂停')
  assert.ok(await page.getByText('确认操作').isDisabled())
  await click('继续')
  assert.equal(await page.evaluate(() => window.dispatched.length), 0)
  await click('确认操作')
  await see('输入「演示标题」')
  await click('确认操作')
  await see('已派发 2 步')
  await page.getByLabel('示范参考').selectOption({ index: 1 })
  await page.getByLabel('输入任务').fill('移动焦点')
  assert.ok(await page.getByTitle('开始任务').isDisabled())
  await page.getByText('参考内容', { exact: true }).click()
  await page.locator('.contextPreview .stack').waitFor()
  const preview = await page.locator('.contextPreview').innerText()
  assert.ok(preview.includes('移动焦点用 Tab') && preview.includes('点击按钮「应用筛选」'))
  assert.ok(!preview.includes('无关条目'))
  assert.equal(await page.evaluate(() => window.plans.length), 0)
  await page.getByRole('checkbox').check()
  await page.getByTitle('开始任务').click()
  await see('移动焦点')
  await click('确认操作')
  await see('模型反馈')
  const { saved, dispatched, plans } = await page.evaluate(() => ({ saved, dispatched, plans }))
  assert.deepEqual(dispatched, [
    { kind: 'button', name: '应用筛选' },
    { kind: 'type', text: '演示标题' },
    { kind: 'key', key: 'tab' },
  ])
  assert.equal(plans[0].demonstration.steps.length, 2)
  assert.deepEqual(plans[0].demonstration.steps[0], dispatched[0])
  assert.equal(plans[1].completed.length, 1)
  for (const secret of ['演示标题', 'test-session-only', '测试控件', '未选中按钮'])
    assert.ok(!saved.includes(secret))
  await page.getByLabel('执行方式').selectOption('local')
  await page.getByLabel('输入任务').fill('按 tab')
  await page.getByTitle('开始任务').click()
  await page.getByText('确认操作', { exact: true }).waitFor()
  await page.getByTitle('停止', { exact: true }).click()
  await see('已停止')
  assert.equal(await page.evaluate(() => window.dispatched.length), 3)
  await page.goto('http://127.0.0.1:5173/?windows')
  await see('Ctrl ⇧ J')
  await click('检查权限')
  await see('窗口截图 已开启')
  assert.equal(await page.getByText('定位授权程序').count(), 0)
  await page.getByLabel('目标窗口').selectOption('32')
  await click('连接 DSH')
  await see('测试控件')
  await click('示范教学')
  await click('开始录制')
  await click('结束录制')
  await see('点击 (123, 456)')
  assert.equal(await page.getByText(/改用按钮/).count(), 0)
  await click('手动添加')
  assert.equal(await page.locator('option[value="button"]').count(), 0)
  await picture('windows-teach')
  assert.deepEqual(errors, [])
  console.log('UI passed: teaching, review, replay, cloud consent and cancellation (mock IPC)')
} finally {
  await browser.close()
}
