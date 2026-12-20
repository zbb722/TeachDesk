import assert from 'node:assert/strict'
import test from 'node:test'
import { context, pack, project, unpack } from '../src/core.ts'
import {
  classifyError,
  formatOutcomeLabel,
  formatUserError,
  mergeTaskWithRevisions,
  resolveSkillLaunchPlan,
} from '../src/runtime.ts'
import {
  activeStepsFromSemantic,
  cleanRecording,
  describeSemanticStep,
  detectParamCandidates,
  ensureSemanticSteps,
  fuseDemoIntoSkill,
  sanitizeSemanticSteps,
  skillApplications,
} from '../src/skill.ts'

const sampleSteps = [
  { kind: 'button', name: '导出' },
  { kind: 'type', text: 'report.csv' },
  { kind: 'key', key: 'return' },
]

const sampleSkill = (over = {}) => ({
  id: 's1',
  name: '批量导出',
  bundle: 'com.originlab.origin',
  note: '导出数据表',
  scope: 'window',
  applications: ['com.originlab.origin'],
  schemaVersion: 2,
  approved: true,
  versions: [sampleSteps],
  ...over,
})

test('global mode allows app-specific skills, auto-prepends switch, and passes revisions in context()', () => {
  const skill = sampleSkill({ approved: true })
  const plan = resolveSkillLaunchPlan(skill, sampleSteps, {
    scope: 'global',
    target: { id: 1, pid: 10, name: 'Finder', bundle: 'com.apple.finder', width: 1200, height: 800 },
  })
  assert.equal(plan.mode, 'direct')
  assert.equal(plan.requiredApp, 'com.originlab.origin')
  assert.deepEqual(plan.prependSwitch, { kind: 'switch', app: 'com.originlab.origin' })
  assert.equal(plan.steps.length, sampleSteps.length + 1)
  assert.equal(plan.steps[0].kind, 'switch')

  // When already on target app, do not prepend redundant switch
  const sameTargetPlan = resolveSkillLaunchPlan(skill, sampleSteps, {
    scope: 'global',
    target: { id: 2, pid: 11, name: 'Origin', bundle: 'com.originlab.origin', width: 1200, height: 800 },
  })
  assert.equal(sameTargetPlan.mode, 'direct')
  assert.equal(sameTargetPlan.prependSwitch, undefined)
  assert.equal(sameTargetPlan.steps.length, sampleSteps.length)

  // context() allows app-specific skill when globalMode is true and forwards revisions
  const p = {
    ...project('默认'),
    knowledge: '导出数据时保留表头\n不要覆盖旧文件',
    skills: [skill],
  }
  const ctx = context(p, '导出当前图表', undefined, [], skill, {
    globalMode: true,
    revisions: ['改成只导出前两列', '保留表头'],
  })
  assert.equal(ctx.demonstration?.name, '批量导出')
  assert.deepEqual(ctx.revisions, ['改成只导出前两列', '保留表头'])
  assert.equal(ctx.globalMode, true)
})

test('window mode prompts once before expanding scope for cross-app skill and blocks unapproved skills', () => {
  const skill = sampleSkill({ approved: true })
  const cross = resolveSkillLaunchPlan(skill, sampleSteps, {
    scope: 'window',
    target: { id: 1, pid: 10, name: 'Finder', bundle: 'com.apple.finder', width: 1200, height: 800 },
  })
  assert.equal(cross.mode, 'needs_scope_switch')
  assert.equal(cross.requiredApp, 'com.originlab.origin')

  const same = resolveSkillLaunchPlan(skill, sampleSteps, {
    scope: 'window',
    target: { id: 2, pid: 11, name: 'Origin', bundle: 'com.originlab.origin', width: 1200, height: 800 },
  })
  assert.equal(same.mode, 'direct')
  assert.equal(same.prependSwitch, undefined)

  const unapproved = resolveSkillLaunchPlan(sampleSkill({ approved: false }), sampleSteps, {
    scope: 'global',
  })
  assert.equal(unapproved.mode, 'blocked')
})

test('cleanRecording merges scrolls, flags drags as suspect, folds bounces & accidental taps, and matches buttons', () => {
  const raw = [
    // App switch bounce: Notes -> Notes (merged) -> Preview (Notes folded as bounce)
    { kind: 'switch', app: 'com.apple.Notes', name: '备忘录', ms: 100 },
    { kind: 'switch', app: 'com.apple.Notes', name: '备忘录', ms: 160 },
    { kind: 'switch', app: 'com.apple.Preview', name: '预览', ms: 240 },
    // Consecutive scrolls should merge
    { kind: 'scroll', x: 500, y: 500, delta: -3, ms: 300 },
    { kind: 'scroll', x: 510, y: 505, delta: -4, ms: 420 },
    // Drag (down -> distant up) must stay flagged as suspect, never normal click
    { kind: 'click', x: 100, y: 120, ms: 600 },
    { kind: 'up', x: 340, y: 260, ms: 900 },
    // Genuine click on known button + genuine double click (180ms apart) + accidental rapid tap (60ms apart)
    { kind: 'click', x: 500, y: 400, ms: 1200 },
    { kind: 'up', x: 501, y: 400, ms: 1230 },
    { kind: 'click', x: 502, y: 401, ms: 1380 },
    { kind: 'up', x: 502, y: 401, ms: 1410 },
    { kind: 'click', x: 502, y: 401, ms: 1440 },
    { kind: 'up', x: 502, y: 401, ms: 1460 },
  ]
  const buttons = [{ name: '应用筛选', rect: [480, 385, 60, 30] }]
  const cleaned = cleanRecording(raw, buttons)

  assert.equal(cleaned.mergedCount, 2) // 1 duplicate switch + 1 merged scroll
  assert.equal(cleaned.foldedCount, 2) // 1 switch bounce + 1 rapid accidental tap (<120ms)
  assert.equal(cleaned.suspectCount, 1) // 1 drag

  const active = activeStepsFromSemantic(cleaned.steps)
  assert.deepEqual(
    active.map((s) => s.kind),
    ['switch', 'scroll', 'click', 'click'],
  )
  assert.equal(active[0].app, 'com.apple.Preview')
  assert.equal(active[1].delta, -7)

  const dragStep = cleaned.steps.find((s) => s.status === 'suspect')
  assert.ok(dragStep)
  assert.equal(dragStep.target?.role, 'drag')

  const dblStep = cleaned.steps.find((s) => s.intent.includes('双击'))
  assert.ok(dblStep)
  assert.match(dblStep.intent, /应用筛选/)

  assert.match(describeSemanticStep({ kind: 'switch', app: 'Notes' }), /Notes/)
})

test('lazy v1 to v2 migration, parameter candidates (excluding secrets), and multi-demo fusion', () => {
  const v1 = {
    id: 'legacy1',
    name: '导出图表',
    bundle: 'com.originlab.origin',
    note: '',
    approved: true,
    versions: [
      [
        { kind: 'button', name: '导出' },
        { kind: 'type', text: 'sample_A.csv' },
        { kind: 'type', text: 'sk-1234567890abcdef12345678' },
        { kind: 'key', key: 'return' },
      ],
    ],
  }

  const sem = ensureSemanticSteps(v1)
  assert.equal(sem.length, 4)
  assert.deepEqual(activeStepsFromSemantic(sem), v1.versions[0])
  assert.deepEqual(skillApplications(v1), ['com.originlab.origin'])

  // Secret token must NOT be suggested as parameter candidate
  const candidates = detectParamCandidates(v1.versions[0])
  assert.equal(candidates.length, 1)
  assert.equal(candidates[0].text, 'sample_A.csv')
  assert.equal(candidates[0].suggestedName, '文件名')

  // Fuse a second demonstration with a different filename
  const demo2 = [
    { kind: 'button', name: '导出' },
    { kind: 'type', text: 'sample_B.csv' },
    { kind: 'type', text: 'sk-1234567890abcdef12345678' },
    { kind: 'key', key: 'return' },
  ]
  const fused = fuseDemoIntoSkill(v1, demo2)
  assert.equal(fused.skill.approved, false)
  assert.equal(fused.skill.schemaVersion, 2)
  assert.equal(fused.skill.versions.length, 2)
  assert.deepEqual(fused.summary.parameterized, ['输入内容'])
  assert.equal(fused.skill.versions[1][1].text, '{{输入内容}}')
})

test('pack/unpack preserves v2 semantic metadata, strips approved flag, and sanitizes untrusted semanticSteps', () => {
  const s = sampleSkill({ approved: true })
  s.semanticSteps = ensureSemanticSteps(s)
  const p = {
    ...project('科研工作流'),
    prompt: '先确认保存路径',
    knowledge: '不要覆盖原文件',
    skills: [s],
  }
  const packed = pack(p, true)
  const imported = unpack(packed)
  assert.equal(imported.skills.length, 1)
  assert.equal(imported.skills[0].approved, false)
  assert.equal(imported.skills[0].schemaVersion, 2)
  assert.equal(imported.skills[0].scope, 'window')
  assert.deepEqual(imported.skills[0].applications, ['com.originlab.origin'])
  assert.equal(imported.skills[0].semanticSteps?.length, 3)

  // Sanitize rejects control chars in intent and falls back safely
  const sanitized = sanitizeSemanticSteps(
    [
      { id: 'x1', intent: '正常意图\u0000注入', confidence: 'high' },
      { id: 'x2', intent: '输入文件名', expected: '输入框显示文件名' },
      { id: 'x3', intent: '确认提交' },
    ],
    sampleSteps,
  )
  assert.ok(sanitized)
  assert.equal(sanitized[0].intent, '点击「导出」')
  assert.equal(sanitized[1].expected, '输入框显示文件名')
})

test('structured error classification, outcome labels, and real-time revision merge', () => {
  assert.equal(classifyError('请先在系统设置中开启辅助功能权限').category, 'permission')
  assert.equal(classifyError('目标窗口已关闭').category, 'target_lost')
  assert.equal(classifyError('目标窗口已失焦').category, 'focus_lost')
  assert.equal(classifyError('存在多个同名按钮「确定」').category, 'ambiguous_element')
  assert.equal(classifyError('安全限制：已拒绝敏感应用').category, 'security_blocked')
  assert.equal(classifyError('已停止').category, 'cancelled')
  assert.equal(classifyError('LIVE_INTERRUPTED').category, 'cancelled')
  assert.ok(formatUserError('目标窗口已失焦').includes('前台'))
  assert.equal(formatOutcomeLabel('verified'), '已确认生效')

  const merged = mergeTaskWithRevisions('整理桌面文件', ['跳过 PDF', '按年份归类'])
  assert.match(merged, /整理桌面文件/)
  assert.match(merged, /跳过 PDF/)
  assert.match(merged, /按年份归类/)
})

test('100 native click pairs survive cleanup, export, import and app preparation', () => {
  const events = Array.from({ length: 100 }, (_, i) => [
    { kind: 'click', window: 2, x: i * 8, y: 110, ms: i * 500 },
    { kind: 'up', window: 2, x: i * 8, y: 110, ms: i * 500 + 70 },
  ]).flat()
  const steps = activeStepsFromSemantic(cleanRecording(events).steps)
  assert.equal(steps.length, 100)
  const p = project('载荷分析')
  p.skills = [sampleSkill({ versions: [steps], semanticSteps: undefined })]
  const skill = unpack(pack(p)).skills[0]
  assert.equal(skill.approved, false)
  assert.deepEqual(skill.versions[0], steps)
  const launch = resolveSkillLaunchPlan({ ...skill, approved: true }, steps, { scope: 'global' })
  assert.equal(launch.steps.length, 101)
  assert.equal(launch.steps[0].kind, 'switch')
})

test('an unfinished native pointer gesture, drag or release in another window never becomes a click', () => {
  const down = { kind: 'click', window: 1, x: 40, y: 20 }
  for (const tail of [[], [{ ...down, kind: 'up', window: 2 }], [{ ...down, kind: 'up', x: 140 }]]) {
    const cleaned = cleanRecording([down, ...tail])
    assert.deepEqual(activeStepsFromSemantic(cleaned.steps), [])
    assert.equal(cleaned.suspectCount, 1)
  }
  const click = { ...down, button: { name: '运行分析', rect: [35, 10, 80, 22] } }
  assert.equal(cleanRecording([click, { ...down, kind: 'up' }]).steps[0].target.name, '运行分析')
})

test('the offline engineering project imports as a reviewable, named-control workflow', async () => {
  const { readFile } = await import('node:fs/promises')
  const { parse } = await import('yaml')
  const yaml = await readFile(new URL('./fixtures/engineering.yaml', import.meta.url), 'utf8')
  const [skill] = unpack(parse(yaml, { maxAliasCount: 0 })).skills
  assert.equal(skill.approved, false)
  assert.equal(skill.versions[0].length, 29)
  assert.equal(skill.semanticSteps.at(-1).verifyButton, '关闭报告')
  assert.deepEqual(
    skill.versions[0].filter((s) => s.kind === 'type').map((s) => Number(s.text)),
    [100, 200, 300, 400, 500, 600, 700, 800],
  )
})
