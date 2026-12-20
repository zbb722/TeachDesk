// Run Flash only with --flash. No real desktop, credentials in the fixture, or action script for the model.
import { chromium } from 'playwright-core'
import { cases, planner, left, width, height, target, observe, dispatch } from './lab.mjs'
import { mkdirSync } from 'node:fs'
import assert from 'node:assert/strict'
import {
  context,
  repeatingClick,
  noteDispatch,
  project,
  parseModelJson,
  planLimit,
  selectReasoningEffort,
  stepDelayMs,
} from '../src/core.ts'
import { readPlan } from '../src/experience.ts'

const args = process.argv.slice(2)
const flash = args.includes('--flash')
const selected = args.filter((a) => !a.startsWith('--'))
if (!selected.length) selected.push(...Object.keys(cases))
assert.ok(selected.every((s) => Object.hasOwn(cases, s)))
async function plan(model, page, task) {
  const p = project('离线测试'),
    history = [],
    recentAttempts = []
  let waits = 0,
    checkpoint
  for (;;) {
    const payload = context(p, task, target, history, undefined, {
      recentAttempts,
      waits,
      checkpoint,
      reasoningEffort: selectReasoningEffort({ history }),
    })
    const image = await observe(page)
    const answer = readPlan(parseModelJson(await model.ask(payload, image))).response
    console.log(JSON.stringify(answer))
    const stop = planLimit(answer, history.length, waits)
    if (stop) throw Error(stop)
    if ('blocked' in answer) throw Error('model blocked')
    if ('done' in answer) return { steps: history.length, waits }
    if ('wait' in answer) {
      waits++
      await page.waitForTimeout(800)
      continue
    }
    if (repeatingClick(recentAttempts, history, answer.action, image.data)) throw Error('repeated click')
    for (const [i, s] of answer.actions.entries()) {
      await dispatch(page, s)
      history.push(s)
      if (!i) noteDispatch(recentAttempts, history.length, answer.reason, image.data)
      await page.waitForTimeout(stepDelayMs(s, i + 1 < answer.actions.length))
    }
    checkpoint = answer.checkpoint
  }
}
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const model = flash ? planner() : null
mkdirSync('.local/lab', { recursive: true })
try {
  for (const name of selected) {
    console.log(name)
    const page = await browser.newPage({ viewport: { width, height }, offline: true, acceptDownloads: false })
    try {
      const [task, selector, expected] = cases[name]
      await page.goto(
        new URL(
          './fixtures/' + (name === 'portal-long' ? 'portal.html?extended' : name + '.html'),
          import.meta.url,
        ).href,
      )
      let result
      if (model) result = await plan(model, page, task)
      else await smoke(page, name)
      const output = page.locator(selector)
      assert.ok(await output.isVisible())
      assert.ok((await output.innerText()).includes(expected))
      if (name === 'gis') {
        assert.equal(await page.locator('#radius').inputValue(), '500')
        assert.equal(await page.locator('#campus').getAttribute('aria-pressed'), 'true')
      }
      if (name === 'origin') assert.match(await page.locator('#summary').innerText(), /3\.036x \+ 20\.036/)
      if (name === 'cad') assert.equal(await page.locator('#solid circle').getAttribute('r'), '10')
      console.log(name, 'PASS', result || 'smoke')
    } catch (error) {
      process.exitCode = 1
      console.error(error.message)
      if (!left || error.message.includes('DSH')) break
    } finally {
      await page.screenshot({ path: '.local/lab/' + name + (flash ? '-flash' : '') + '.png' })
      await page.close()
    }
  }
} finally {
  model?.close()
  await browser.close()
}

// Offline UI smoke checks use fixed inputs; the Flash branch never calls these.
async function smoke(page, name) {
  const click = (text) => page.getByRole('button', { name: text, exact: true }).click({ timeout: 3000 })
  const fill = (id, value) => page.locator('#' + id).fill(String(value))
  if (name === 'portal-long') {
    for (const text of [
      '学校 ▾',
      '高性能平台',
      '登录',
      '登录',
      '切换集群',
      '华东集群',
      '切换工作空间',
      '科研空间',
      '应用服务',
      '开发中心',
      '交互开发',
      '运行中',
      '网格分析',
    ])
      await click(text)
  } else if (name === 'portal') {
    for (const text of ['学校 ▾', '高性能平台', '登录', '登录', '应用服务', '开发中心']) await click(text)
  } else if (name === 'cad') {
    await fill('length', 120)
    await fill('width', 80)
    await fill('depth', 12)
    await click('拉伸成型')
    await click('居中通孔')
    await fill('diameter', 20)
    await click('切除贯穿')
    await click('导出 STEP')
  } else if (name === 'origin') {
    for (const text of ['X 时间', 'Y 温度', '散点图', '线性拟合', '导出图形', '600 dpi', '确认导出'])
      await click(text)
  } else {
    await click('学校')
    await fill('radius', 500)
    for (const text of ['生成缓冲区', '按位置选择监测站', '导出选中要素', 'GeoJSON']) await click(text)
  }
}
