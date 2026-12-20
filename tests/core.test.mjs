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
  stepDelayMs,
  selectReasoningEffort,
  parseModelJson,
  MAX_BATCH_ACTIONS,
  MAX_TASK_ACTIONS,
  MAX_TASK_WAITS,
  noteDispatch,
  planLimit,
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
  assert.deepEqual(decision({ action: click, reason: '检查' }).actions, [click])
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
test('multi-action sequence protocol validates entire batch upfront', () => {
  const batch = [click, { kind: 'type', text: 'TeachDesk' }, { kind: 'key', key: 'return' }]
  const out = decision({ actions: batch, reason: '聚焦输入并提交', checkpoint: '已显示搜索结果' })
  assert.deepEqual(out.actions, batch)
  assert.deepEqual(out.action, click)
  assert.equal(out.checkpoint, '已显示搜索结果')
  // Reject mixed, empty, oversized (>MAX_BATCH_ACTIONS), or partially invalid batches
  for (const bad of [
    { actions: [], reason: '空' },
    { actions: Array(MAX_BATCH_ACTIONS + 1).fill(click), reason: '超长' },
    { action: click, actions: [click], reason: '冲突' },
    { actions: [click, { kind: 'shell' }], reason: '含非法步骤' },
    { actions: [click, { kind: 'click', x: 1000, y: 10 }], reason: '越界' },
    { actions: batch, reason: '多字段', extra: true },
  ]) {
    assert.throws(() => decision(bad))
  }
})
test('adaptive waiting replaces fixed 250ms with action-aware delays', () => {
  assert.ok(stepDelayMs({ kind: 'type', text: 'abc' }, true) <= 40)
  assert.ok(stepDelayMs({ kind: 'key', key: 'tab' }, true) <= 40)
  assert.ok(
    stepDelayMs({ kind: 'key', key: 'return' }, false) > stepDelayMs({ kind: 'key', key: 'tab' }, false),
  )
  assert.ok(stepDelayMs(click, true) < 250)
  assert.ok(stepDelayMs({ kind: 'switch', app: 'Edge' }, false) <= 200)
})
test('adaptive reasoning effort defaults to off and escalates on failure or stuck loops', () => {
  assert.equal(selectReasoningEffort({ failures: 0, history: [], hasSkill: false }), 'off')
  assert.equal(selectReasoningEffort({ failures: 0, history: [click], hasSkill: false }), 'off')
  assert.equal(selectReasoningEffort({ failures: 1, history: [click], hasSkill: false }), 'low')
  assert.equal(selectReasoningEffort({ failures: 0, history: [click, click], hasSkill: false }), 'low')
  assert.equal(selectReasoningEffort({ failures: 2, history: [click], hasSkill: false }), 'high')
  assert.equal(
    selectReasoningEffort({ failures: 0, history: [click, click, click], hasSkill: false }),
    'high',
  )
})
test('parseModelJson handles raw JSON, fenced JSON, and rejects incomplete or ambiguous decisions', () => {
  assert.deepEqual(parseModelJson('{"done":"ok"}'), { done: 'ok' })
  assert.deepEqual(parseModelJson('```json\n{"actions":[{"kind":"key","key":"tab"}],"reason":"切换"}\n```'), {
    actions: [{ kind: 'key', key: 'tab' }],
    reason: '切换',
  })
  const dsml =
    '<｜DSML｜invoke name="action"><｜DSML｜parameter name="kind":"click","x":986,"y":31}</｜DSML｜parameter>'
  assert.throws(() => parseModelJson(dsml))
  assert.throws(() => parseModelJson('{"done":"ok"} {"blocked":"no"}'))
  assert.throws(() => parseModelJson('{"actions":[{"kind":"click","x":1,"y":2}'))
  // Reject malformed / out-of-range DSML fragments
  assert.throws(() => parseModelJson('<DSML>"kind":"click","x":1200,"y":31}'))
  assert.throws(() => parseModelJson('<DSML>"kind":"shell","cmd":"rm -rf /"}'))
  assert.throws(() => parseModelJson('plain text without json'))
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
  assert.equal(validate(Array(100).fill(click)).length, 100)
  assert.throws(() => validate(Array(101).fill(click)))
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
  const ctx = context(p, '添加', target, [], skill, {
    globalMode: true,
    reasoningEffort: 'off',
    windows: [
      { pid: 1, id: 1, name: 'Edge', bundle: 'com.microsoft.edgemac', width: 1200, height: 800 },
      { pid: 1, id: 2, name: 'Edge', bundle: 'com.microsoft.edgemac', width: 1200, height: 800 },
    ],
  })
  assert.deepEqual(ctx.knowledge, ['添加一行'])
  assert.equal(ctx.reasoningEffort, 'off')
  assert.equal(ctx.availableWindows.length, 1)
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

test('reobserve after transitions and before using new coordinates', () => {
  const type = { kind: 'type', text: 'test' }
  const enter = { kind: 'key', key: 'return' }
  for (const first of [enter, { kind: 'switch', app: 'Sample' }, { kind: 'scroll', x: 2, y: 3, delta: 1 }]) {
    const next = decision({ actions: [first, click, type], reason: '测试', checkpoint: '完成' })
    assert.deepEqual(next.actions, [first])
    assert.equal(next.checkpoint, undefined)
  }
  assert.deepEqual(decision({ actions: [click, type, click], reason: '测试' }).actions, [click, type])
  assert.throws(() => decision({ actions: [enter, { kind: 'invalid' }], reason: '测试' }))
})

test('allow read-only completion at the action limit, never split a final input batch', () => {
  const cap = MAX_TASK_ACTIONS
  assert.equal(cap, 32)
  const group = decision({ actions: [click, { kind: 'type', text: '120' }], reason: '输入长度' })
  assert.equal(planLimit(group, cap - 2, 0), undefined)
  assert.ok(planLimit(group, cap - 1, 0))
  assert.ok(planLimit(decision({ action: click, reason: '重复' }), cap, 0))
  assert.equal(planLimit(decision({ done: '已显示结果' }), cap, 0), undefined)
  assert.equal(planLimit(decision({ blocked: '未显示结果' }), cap, 0), undefined)
  const wait = decision({ wait: '正在加载' })
  assert.equal(planLimit(wait, 12, 0), undefined)
  assert.ok(planLimit(wait, cap, 0))
  assert.ok(planLimit(wait, 0, MAX_TASK_WAITS))
  assert.throws(() => decision({ wait: '加载', action: click }))
})
test('planning preserves recent attempts separately from the dispatched actions', () => {
  const attempts = []
  for (let i = 1; i <= 14; i++) noteDispatch(attempts, i, '步骤' + i)
  const payload = context(project('测试'), '打开指定模块', target, Array(14).fill(click), undefined, {
    recentAttempts: attempts,
    waits: 1,
  })
  assert.equal(payload.completed.length, 14)
  assert.equal(payload.recentAttempts.length, 6)
  assert.deepEqual(payload.recentAttempts[0], { step: 9, intent: '步骤9' })
  assert.equal(payload.actionsRemaining, 18)
  assert.equal(payload.waitsRemaining, 3)
})
