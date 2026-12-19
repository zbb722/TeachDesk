import assert from 'node:assert/strict'
import test from 'node:test'
import { project, pack, unpack } from '../src/core.ts'
import { gestures, feedback, makeExperience, recall, settle, readPlan } from '../src/experience.ts'

const target = { name: 'Chart', bundle: 'example.chart' }
const lesson = { kind: 'optimization', when: '调整坐标轴', how: '双击坐标轴', result: '显示属性窗口' }
const click = { kind: 'click', x: 250, y: 900 }
const sample = () => makeExperience(lesson, target, [click])
const space = () => ({ ...project('绘图'), learning: true, experiences: [sample()] })

test('corrections cannot inject executable steps or private input', () => {
  const plan = readPlan({ done: 'ok', lesson: { ...lesson, action: { kind: 'type', text: 'x' } } })
  assert.deepEqual(plan.response, { done: 'ok' })
  assert.throws(() => readPlan({ lesson, done: 'ok', action: click }))
  assert.throws(() => readPlan({ lesson, action: { kind: 'shell' }, reason: 'test' }))
  assert.equal(makeExperience(lesson, target, []), undefined)
  for (const step of [
    { kind: 'type', text: 'hidden' },
    { kind: 'switch', app: 'x' },
    { kind: 'click', x: 1050, y: 100 },
  ])
    assert.equal(makeExperience(lesson, target, [step]), undefined)
  for (const how of ['请填写密码', '验证 user@email.com', '/Users/name', 'token 1234', '点击 345,200'])
    assert.equal(makeExperience({ ...lesson, how }, target, [click]), undefined)
})
test('learning requires opt-in, visible task completion and matching application', () => {
  const p = space()
  const f = feedback()
  f.candidates.push(sample())
  assert.deepEqual(settle({ ...p, learning: false }, f, true), {})
  assert.equal(settle({ ...p, experiences: [] }, f, false).experiences.length, 0)
  const text = '调整坐标轴颜色'
  assert.equal(recall(p, target, text, f).length, 1)
  assert.equal(recall(p, { ...target, bundle: 'other' }, text, f).length, 0)
  assert.equal(recall({ ...p, learning: false }, target, text, f).length, 0)
  assert.equal(recall(p, target, '编辑表格', f).length, 0)
  const many = recall({ ...p, experiences: Array.from({ length: 10 }, sample) }, target, text, f)
  assert.equal(many.length, 3)
  assert.ok(!JSON.stringify(many).includes('250'))
})
test('correction reduces ranking, three independent uses yield a single unapproved draft', () => {
  const p = space(),
    id = p.experiences[0].id
  const run = (corrected = false) => {
    const f = feedback()
    f.used.add(id)
    f.used.add(id)
    if (corrected) f.corrected.add(id)
    Object.assign(p, settle(p, f, true))
  }
  run()
  run()
  assert.equal(p.skills.length, 0)
  run()
  run()
  assert.equal(p.skills.length, 1)
  assert.equal(p.skills[0].approved, false)
  const exported = unpack(pack(p, true))
  assert.ok(!exported.learning && !exported.experiences && !exported.skills.length)
  run(true)
  run(true)
  assert.equal(recall(p, target, '调整坐标轴', feedback()).length, 0)
})
test('double clicks and drags are planning evidence, drag cannot become a click draft', () => {
  const down = { ...click, ms: 50 },
    up = { ...click, kind: 'up', ms: 75 }
  const events = gestures([down, up, { ...down, ms: 265 }, up])
  assert.deepEqual(events, [{ kind: 'doubleClick', x: 250, y: 900 }])
  assert.deepEqual(makeExperience(lesson, target, events).steps, [click, click])
  const drag = gestures([down, { ...up, y: 200 }])
  assert.deepEqual(drag, [{ kind: 'drag', x: 250, y: 900, toX: 250, toY: 200 }])
  assert.deepEqual(makeExperience(lesson, target, drag).steps, [])
  assert.throws(() => gestures([{ kind: 'type', text: 'x' }]))
})
