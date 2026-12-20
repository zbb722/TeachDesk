import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import assert from 'node:assert/strict'
const cases = {
  'portal-long': [
    '打开 Edge 学校收藏夹里的高性能平台，点登录，再点学校统一登录进入工作台。切换到华东集群下的科研空间，打开开发中心，进入交互开发，筛选运行中实例，打开“网格分析”的实例详情。不要启动或停止实例。',
    '#instance',
    '华东集群 · 科研空间 · 运行中 · 8 核 / 32 GB',
  ],
  portal: [
    '打开 Edge 学校收藏夹里的高性能平台，点登录，跳转到学校统一登录页面后再点登录，进入高性能平台，最后打开开发中心。',
    '#environments',
    '开发环境列表',
  ],
  cad: [
    '在 CAD 里建立一块长 120、宽 80、厚 12 毫米的矩形板，加一个直径 20 毫米的居中通孔，导出 STEP。',
    '#result',
    '120 × 80 × 12 mm · 通孔 Ø20 mm · STEP',
  ],
  origin: [
    '用 Origin 将时间作为 X、温度作为 Y 绘制散点图，添加线性拟合，导出 600 dpi 的 PNG。',
    '#result',
    '时间 / 温度 · 散点图 · 线性拟合 · PNG 600 dpi',
  ],
  gis: [
    '用 GIS 找出距离学校 500 米以内的监测站，选中后把选中的站点导出为 GeoJSON。',
    '#result',
    'GeoJSON · A、C、D',
  ],
}
const cap = Number(process.env.TEACHDESK_FLASH_LIMIT || 60)
assert.ok(Number.isInteger(cap) && cap >= 1 && cap <= 60)
let left = cap
function planner() {
  const child = spawn(
    'cargo',
    ['test', '--manifest-path', 'src-tauri/Cargo.toml', 'fixture_planner', '--', '--ignored', '--nocapture'],
    { env: { ...process.env, TEACHDESK_FLASH_LIMIT: String(cap) }, stdio: ['pipe', 'pipe', 'inherit'] },
  )
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  return {
    async ask(payload, image) {
      if (!left) throw Error('request cap')
      child.stdin.write(JSON.stringify({ payload, image }) + '\n')
      for (;;) {
        const { done, value } = await lines.next()
        if (done) throw Error('planner exited')
        if (!value.startsWith('FLASH ')) continue
        const response = JSON.parse(value.slice(6))
        left = response.left
        console.log('Flash requests:', cap - left)
        if (response.result.Err) throw Error(response.result.Err)
        return response.result.Ok
      }
    },
    close: () => child.stdin.end(),
  }
}

const width = 1120,
  height = 740
const target = { name: 'Microsoft Edge', bundle: 'com.microsoft.edgemac', width, height, id: 1, pid: 1 }
async function observe(page) {
  const hints = await page.evaluate(() => {
    const scope = document.querySelector('dialog[open]') || document
    return [...scope.querySelectorAll('button,input')]
      .flatMap((el) => {
        const r = el.getBoundingClientRect(),
          x = r.x + r.width / 2,
          y = r.y + r.height / 2
        if (!r.width || el.disabled || !el.contains(document.elementFromPoint(x, y))) return []
        const label = el.getAttribute('aria-label') || el.labels?.[0]?.innerText || el.innerText
        return [
          (el.tagName === 'INPUT' ? 'TextField' : 'Button') +
            ' ' +
            JSON.stringify(label.trim()) +
            ' (' +
            Math.round((x * 999) / innerWidth) +
            ',' +
            Math.round((y * 999) / innerHeight) +
            ')',
        ]
      })
      .join('\n')
  })
  return {
    mimeType: 'image/jpeg',
    data: (await page.screenshot({ type: 'jpeg', quality: 85 })).toString('base64'),
    hints,
  }
}
async function dispatch(page, s) {
  const keys = {
    return: 'Enter',
    tab: 'Tab',
    escape: 'Escape',
    space: 'Space',
    left: 'ArrowLeft',
    right: 'ArrowRight',
    down: 'ArrowDown',
    up: 'ArrowUp',
  }
  if (s.kind === 'click') await page.mouse.click((s.x * width) / 999, (s.y * height) / 999)
  else if (s.kind === 'scroll') {
    await page.mouse.move((s.x * width) / 999, (s.y * height) / 999)
    await page.mouse.wheel(0, -s.delta * 65)
  } else if (s.kind === 'button')
    await page.getByRole('button', { name: s.name, exact: true }).click({ timeout: 2000 })
  else if (s.kind === 'type') await page.keyboard.insertText(s.text)
  else if (s.kind === 'key') await page.keyboard.press(keys[s.key])
  else throw Error('unsupported action for isolated page')
}

export { cases, planner, left, width, height, target, observe, dispatch }
