import test from 'node:test'
import assert from 'node:assert/strict'
import {
  suggestButton,
  validate,
  localTask,
  point,
  params,
  bind,
  pack,
  unpack,
  project,
  context,
  decision,
  describe,
} from '../src/core.ts'

const target = { name: 'Example', bundle: 'org.example.app' }
const click = { kind: 'click', x: 200, y: 400 }
const steps = [click, { kind: 'type', text: '条目 {{名称}}' }]
const skill = {
  name: '添加',
  id: 'local',
  bundle: target.bundle,
  note: '填写',
  approved: true,
  versions: [steps],
}

test('normalize window points and parse local instructions', () => {
  assert.deepEqual(point(0.2, 0.4), { x: 200, y: 400 })
  assert.deepEqual(point(1, -0.01), { x: 999, y: 0 })
  assert.deepEqual(localTask('点击 200，400'), click)
  assert.deepEqual(localTask('向下滚动 4 行'), { kind: 'scroll', x: 500, y: 500, delta: -4 })
  assert.equal(localTask('按 Tab').key, 'tab')
  assert.equal(describe(localTask('输入 private'), true).includes('private'), false)
})
test('allow exactly one model action or outcome', () => {
  assert.deepEqual(decision({ action: click, reason: '检查' }).action, click)
  assert.equal(decision({ blocked: '不可见' }).blocked, '不可见')
  assert.equal(decision({ done: '已显示' }).done, '已显示')
  for (const item of [
    { done: '好', action: click },
    { action: click, code: 'x' },
    [click],
    { action: click },
  ])
    assert.throws(() => decision(item))
})
test('reject unsupported inputs, extra fields and out-of-range steps', () => {
  for (const item of [
    { ...click, x: 1000 },
    { ...click, app: 'other' },
    { kind: 'key', key: 'cmd+w' },
    { kind: 'type', text: 'a\nb' },
    { kind: 'type', text: 'a\u202Eb' },
    { ...click, kind: 'scroll', delta: 0 },
    { kind: 'shell' },
  ])
    assert.throws(() => validate([item]))
  assert.throws(() => validate(Array(21).fill(click)))
})
test('validate templates and bound input', () => {
  assert.deepEqual(params(validate(steps, true)), ['名称'])
  assert.throws(() => bind(steps, {}))
  assert.throws(() => bind(steps, { 名称: 'a\rb' }))
  assert.equal(bind(steps, { 名称: '表格' })[1].text, '条目 表格')
})
test('only approved skills for this app and relevant notes enter the model context', () => {
  const p = project('助手')
  p.knowledge = '添加一行\nREDACTED'
  assert.deepEqual(context(p, '添加', target, [], skill).knowledge, ['添加一行'])
  assert.throws(() => context(p, '添加', target, [], { ...skill, approved: false }))
  assert.throws(() => context(p, '添加', target, [], { ...skill, bundle: 'elsewhere' }))
})
test('project import strips identity, consent, history and skill approvals', () => {
  const p = project('助手')
  Object.assign(p, {
    allowed: target.bundle,
    skills: [skill],
    history: [{ task: 'private' }],
    knowledge: 'private',
    prompt: 'private',
  })
  const basic = pack(p, false)
  assert.ok(!JSON.stringify(basic).includes('private'))
  const out = unpack({ ...basic, allowed: p.allowed })
  assert.equal(out.allowed, '')
  assert.notEqual(out.id, p.id)
  assert.equal(out.skills[0].approved, false)
  assert.deepEqual(out.skills[0].versions, [steps])
  assert.equal(unpack(pack(p, true)).knowledge, 'private')
  assert.throws(() => unpack({ ...basic, skills: [{ ...skill, versions: [[{ kind: 'shell' }]] }] }))
})

test('offer button hints only for unique, unambiguous hits', () => {
  const button = { name: '确定', rect: [100, 300, 300, 200] }
  assert.equal(suggestButton(click, [button]), '确定')
  assert.equal(suggestButton(click, [button, { ...button, name: '其他' }]), undefined)
  assert.equal(suggestButton(click, [button, { ...button, rect: [0, 0, 10, 10] }]), undefined)
  assert.equal(suggestButton({ ...click, x: 400 }, [button]), undefined)
  assert.equal(suggestButton({ ...click, kind: 'scroll', delta: -3 }, [button]), undefined)
})
test('a named button has no fallback, snapshot id or private log label', () => {
  const step = localTask('点击按钮 确定')
  assert.deepEqual(step, { kind: 'button', name: '确定' })
  assert.deepEqual(decision({ action: step, reason: '确认' }).action, step)
  assert.equal(describe(step, true).includes('确定'), false)
  for (const extra of [
    { x: 123, y: 456 },
    { id: 123 },
    { name: ' ' },
    { name: '\nX' },
    { name: 'a'.repeat(101) },
  ]) {
    assert.throws(() => validate([{ ...step, ...extra }]))
  }
  const p = project('测试')
  p.skills = [{ ...skill, versions: [[step]] }]
  const imported = unpack(pack(p, false))
  assert.deepEqual(imported.skills[0].versions, [[step]])
  assert.equal(imported.skills[0].approved, false)
})
