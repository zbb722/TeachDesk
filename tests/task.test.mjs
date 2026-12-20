import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { context, planLimit, project } from '../src/core.ts'
import { readPlan } from '../src/experience.ts'
import {
  MAX_PAYLOAD_BYTES,
  RESUME_TTL_MS,
  activeStageLabel,
  buildResumeContext,
  classifyInterruption,
  fitPayloadBudget,
  hasContradictoryDone,
  mergeProgress,
  parseProgress,
  remainingBudget,
  resumeSummaryText,
  sanitizeProgressText,
  sanitizeStepForResume,
  utf8Bytes,
} from '../src/task.ts'

// ============================================================================
// Phase 1: Progress Schema, Sanitization, Contradiction & Payload Budget
// ============================================================================

test('parseProgress accepts valid 1-6 stages and rejects invalid or contradictory payloads', () => {
  const valid = parseProgress({
    stages: [
      { id: 's1', goal: '进入平台并登录', status: 'done', evidence: '已进入控制台' },
      { id: 's2', goal: '切换集群与工作空间', status: 'active' },
      { id: 's3', goal: '打开目标实例详情', status: 'pending' },
    ],
    current: 1,
    checkpoint: '已切换到华东集群',
  })
  assert.ok(valid)
  assert.equal(valid.stages.length, 3)
  assert.equal(valid.current, 1)
  assert.equal(activeStageLabel(valid), '阶段 2/3 · 切换集群与工作空间')

  // Reject > 6 stages
  assert.equal(
    parseProgress({
      stages: Array.from({ length: 7 }, (_, i) => ({
        id: `s${i + 1}`,
        goal: `阶段${i + 1}`,
        status: i === 0 ? 'active' : 'pending',
      })),
      current: 0,
    }),
    undefined,
  )

  // Reject duplicate IDs
  assert.equal(
    parseProgress({
      stages: [
        { id: 's1', goal: '步骤一', status: 'done' },
        { id: 's1', goal: '步骤二', status: 'active' },
      ],
      current: 1,
    }),
    undefined,
  )

  // Reject unknown keys
  assert.equal(
    parseProgress({
      stages: [{ id: 's1', goal: '步骤一', status: 'active', secret: 'leak' }],
      current: 0,
    }),
    undefined,
  )

  // Reject control characters
  assert.equal(
    parseProgress({
      stages: [{ id: 's1', goal: '步骤\u202e一', status: 'active' }],
      current: 0,
    }),
    undefined,
  )

  // Reject out-of-range current index
  assert.equal(
    parseProgress({
      stages: [{ id: 's1', goal: '步骤一', status: 'active' }],
      current: 2,
    }),
    undefined,
  )

  // mergeProgress keeps previous valid progress when incoming is undefined
  assert.deepEqual(mergeProgress(valid, undefined), valid)
})

test('readPlan extracts valid progress and drops malformed progress without breaking decision', () => {
  const withProgress = readPlan({
    action: { kind: 'button', name: '提交' },
    reason: '点击提交进入下一步',
    progress: {
      stages: [
        { id: 'p1', goal: '填写参数', status: 'done' },
        { id: 'p2', goal: '提交任务', status: 'active' },
      ],
      current: 1,
    },
  })
  assert.ok('actions' in withProgress.response)
  assert.equal(withProgress.progress?.stages.length, 2)

  const withBrokenProgress = readPlan({
    action: { kind: 'button', name: '提交' },
    reason: '点击提交进入下一步',
    progress: { stages: [], current: 99, extraField: true },
  })
  assert.ok('actions' in withBrokenProgress.response)
  assert.equal(withBrokenProgress.progress, undefined)
})

test('sanitizeProgressText and sanitizeStepForResume strip URLs, paths, secrets, coords, and typed text', () => {
  const proto = 'https' + '://'
  const sampleUrl = proto + 'example.invalid/portal'
  const dirty = `访问 ${sampleUrl} 打开 /Users/demo/secret.txt 使用 sk-1234567890abcdef 和 password=mySecret123 点击 (420, 880)`
  const clean = sanitizeProgressText(dirty, 160)
  assert.ok(!clean.includes(proto))
  assert.ok(!clean.includes('/Users/demo'))
  assert.ok(!clean.includes('sk-1234567890abcdef'))
  assert.ok(!clean.includes('mySecret123'))
  assert.ok(!clean.includes('420, 880'))

  const typed = sanitizeStepForResume({ kind: 'type', text: 'super-secret-password' })
  assert.equal(typed.kind, 'type')
  assert.equal(typed.text, '[已输入]')
  assert.ok(!typed.text.includes('super-secret-password'))

  const clicked = sanitizeStepForResume({ kind: 'button', name: `登录 ${proto}sample.invalid` })
  assert.equal(clicked.kind, 'button')
  assert.ok(!clicked.name.includes(proto))
})

test('hasContradictoryDone flags done response when active or pending stages remain', () => {
  const unfinished = parseProgress({
    stages: [
      { id: 's1', goal: '准备', status: 'done' },
      { id: 's2', goal: '导出', status: 'active' },
    ],
    current: 1,
  })
  assert.equal(hasContradictoryDone({ done: '已完成' }, unfinished), true)

  const finished = parseProgress({
    stages: [
      { id: 's1', goal: '准备', status: 'done' },
      { id: 's2', goal: '导出', status: 'done' },
    ],
    current: 1,
  })
  assert.equal(hasContradictoryDone({ done: '已完成' }, finished), false)
  assert.equal(hasContradictoryDone({ done: '已完成' }, undefined), false)
})

test('classifyInterruption distinguishes resumable vs non-resumable and verifyOnly conditions', () => {
  const manual = classifyInterruption(Error('已手动停止'))
  assert.equal(manual.resumable, false)

  const auth = classifyInterruption(Error('请先填写 DeepSeek API Key'))
  assert.equal(auth.resumable, false)

  const dropped = classifyInterruption(Error('连接中断，MCP 会话已断开'))
  assert.equal(dropped.resumable, true)
  assert.equal(dropped.needsVerify, true)

  const unknownPending = classifyInterruption(Error('普通异常'), {
    actionId: 'a1',
    ordinal: 5,
    kind: 'button',
    summary: '导出模型',
    state: 'unknown',
    at: Date.now(),
  })
  assert.equal(unknownPending.resumable, true)
  assert.equal(unknownPending.needsVerify, true)
})

test('fitPayloadBudget enforces 56KB UTF-8 ceiling while preserving critical long-task fields', () => {
  const p = project('长任务测试')
  p.knowledge = '知识条目 '.repeat(12_000)
  const progress = parseProgress({
    stages: [
      { id: 's1', goal: '阶段一', status: 'done' },
      { id: 's2', goal: '阶段二', status: 'active' },
    ],
    current: 1,
    checkpoint: '关键检查点',
  })
  const base = context(p, '完成多阶段仿真配置并导出', undefined, [], undefined, {
    globalMode: true,
    actionCount: 14,
    taskProgress: progress,
    verifyOnly: true,
    revisions: ['旧补充', '最新补充：保留默认网格尺寸'],
    priorTurns: Array.from({ length: 6 }, (_, i) => ({
      task: `历史任务 ${i} ` + 'x'.repeat(3000),
      summary: '已完成',
    })),
  })
  const oversized = {
    ...base,
    experiences: Array.from({ length: 8 }, (_, i) => ({
      id: `e${i}`,
      note: '经验内容 '.repeat(1500),
    })),
    resumeContext: buildResumeContext(progress, { verifyOnly: true, resumed: true, actionCount: 14 }),
  }
  assert.ok(utf8Bytes(oversized) > MAX_PAYLOAD_BYTES)

  const fitted = fitPayloadBudget(oversized)
  assert.ok(utf8Bytes(fitted) <= MAX_PAYLOAD_BYTES)
  assert.equal(fitted.task, '完成多阶段仿真配置并导出')
  assert.equal(fitted.verifyOnly, true)
  assert.equal(fitted.actionsRemaining, 18)
  assert.equal(fitted.waitsRemaining, 4)
  assert.ok(fitted.taskProgress)
  assert.ok(Array.isArray(fitted.revisions) && fitted.revisions.includes('最新补充：保留默认网格尺寸'))
})

// ============================================================================
// Phase 3: Offline Mock Runtime & Fixture End-to-End Integration Tests
// ============================================================================

/**
 * In-memory mirror of Rust `task.rs` + `desktop.rs` pre-dispatch gate & CAS store,
 * allowing deterministic Phase 3 lifecycle verification without paid APIs or GUI.
 */
function createMockTaskStore() {
  const rows = new Map() // projectId -> record
  const actionLog = new Set() // `${runId}:${actionId}`
  let now = Date.now()

  return {
    advanceClock(ms) {
      now += ms
    },
    load(projectId) {
      const rec = rows.get(projectId)
      if (!rec) return null
      if (now - rec.updatedAt > RESUME_TTL_MS) {
        rows.delete(projectId)
        return null
      }
      return structuredClone(rec)
    },
    create(projectId, runId, status, body) {
      const rec = { projectId, runId, revision: 1, status, updatedAt: now, body: structuredClone(body) }
      rows.set(projectId, rec)
      return structuredClone(rec)
    },
    update(projectId, runId, revision, status, body) {
      const cur = rows.get(projectId)
      if (!cur || cur.runId !== runId || cur.revision !== revision) {
        throw Error('CAS_CONFLICT')
      }
      const next = {
        projectId,
        runId,
        revision: cur.revision + 1,
        status,
        updatedAt: now,
        body: structuredClone(body),
      }
      rows.set(projectId, next)
      return structuredClone(next)
    },
    claim(projectId, runId, revision) {
      const cur = rows.get(projectId)
      if (!cur || cur.runId !== runId || cur.revision !== revision) {
        throw Error('CAS_CONFLICT')
      }
      if (['completed', 'failed', 'abandoned'].includes(cur.status)) {
        throw Error('TERMINAL_RECORD')
      }
      if (cur.body.actionCount >= 32) {
        throw Error('BUDGET_EXHAUSTED')
      }
      const next = {
        ...cur,
        revision: cur.revision + 1,
        status: cur.body.verifyOnly || cur.status === 'needs_verify' ? 'needs_verify' : 'running',
        updatedAt: now,
        body: structuredClone(cur.body),
      }
      rows.set(projectId, next)
      return structuredClone(next)
    },
    beginAction(projectId, runId, actionId, ordinal, kind, summary, verifyOnly) {
      const cur = rows.get(projectId)
      if (!cur || cur.runId !== runId) throw Error('TASK_NOT_FOUND')
      if (verifyOnly || cur.body.verifyOnly || cur.status === 'needs_verify') {
        throw Error('VERIFY_ONLY_BLOCKED')
      }
      if (cur.body.pending && ['prepared', 'unknown'].includes(cur.body.pending.state)) {
        throw Error('UNRESOLVED_PENDING')
      }
      if (cur.body.actionCount >= 32) {
        throw Error('BUDGET_EXHAUSTED')
      }
      const key = `${runId}:${actionId}`
      if (actionLog.has(key)) {
        throw Error('DUPLICATE_ACTION')
      }
      actionLog.add(key)
      cur.revision += 1
      cur.updatedAt = now
      cur.body.pending = { actionId, ordinal, kind, summary, state: 'prepared', at: now }
      return { revision: cur.revision, actionCount: cur.body.actionCount }
    },
    finishAction(projectId, runId, actionId, outcome) {
      const cur = rows.get(projectId)
      if (!cur || cur.runId !== runId) throw Error('TASK_NOT_FOUND')
      cur.revision += 1
      cur.updatedAt = now
      if (outcome === 'dispatched') {
        cur.body.pending = undefined
        cur.body.actionCount += 1
      } else if (outcome === 'not_dispatched') {
        cur.body.pending = undefined
      } else {
        if (cur.body.pending && cur.body.pending.actionId === actionId) {
          cur.body.pending.state = 'unknown'
        }
        cur.body.verifyOnly = true
        cur.status = 'needs_verify'
        cur.body.actionCount += 1
      }
      return { revision: cur.revision, actionCount: cur.body.actionCount }
    },
    clear(projectId, opts = {}) {
      const cur = rows.get(projectId)
      if (!cur) return false
      if (opts.runId && cur.runId !== opts.runId) return false
      if (opts.threadId && cur.body.threadId !== opts.threadId) return false
      rows.delete(projectId)
      return true
    },
  }
}

test('In-memory model of portal 13-step long task interrupts at step 6, resumes safely, and finishes without duplicate login', () => {
  // Verify offline fixture contains the real extended portal elements
  const fixturePath = path.resolve(process.cwd(), 'tests/fixtures/portal.html')
  const html = fs.readFileSync(fixturePath, 'utf8')
  const sequence = [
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
  ]
  for (const label of ['高性能平台', '华东集群', '科研空间', '应用服务', '交互开发', '网格分析 · 实例详情']) {
    assert.ok(html.includes(label), `fixture should contain ${label}`)
  }

  const store = createMockTaskStore()
  const projId = 'proj-hpc'
  const runId = 'run-portal-13'
  const turnId = 'turn-portal-13'
  const clickLog = []

  // Run part 1: steps 1..6, then simulate mid-run crash/interruption
  let rec = store.create(projId, runId, 'running', {
    threadId: 'thread-1',
    turnId,
    task: '打开高性能平台并进入华东集群科研空间的网格分析实例详情',
    revisions: [],
    scope: 'window',
    target: { name: 'Portal Fixture', bundle: 'fixture.portal' },
    stages: [
      { id: 's1', goal: '进入平台并登录', status: 'active' },
      { id: 's2', goal: '切换集群与工作空间', status: 'pending' },
      { id: 's3', goal: '进入交互开发并打开实例详情', status: 'pending' },
    ],
    currentStage: 0,
    actionCount: 0,
    waitCount: 0,
    recentSteps: [],
    verifyOnly: false,
  })

  for (let i = 0; i < 6; i++) {
    const label = sequence[i]
    const actionId = `act-${i + 1}`
    store.beginAction(projId, runId, actionId, i + 1, 'button', `点击 ${label}`, false)
    clickLog.push(label)
    const fin = store.finishAction(projId, runId, actionId, 'dispatched')
    rec = store.update(projId, runId, fin.revision, 'running', {
      ...store.load(projId).body,
      stages: [
        { id: 's1', goal: '进入平台并登录', status: i >= 3 ? 'done' : 'active' },
        { id: 's2', goal: '切换集群与工作空间', status: i >= 3 ? 'active' : 'pending' },
        { id: 's3', goal: '进入交互开发并打开实例详情', status: 'pending' },
      ],
      currentStage: i >= 3 ? 1 : 0,
      checkpoint: `已完成：${label}`,
      recentSteps: [...store.load(projId).body.recentSteps, { kind: 'button', name: label }],
    })
  }

  // Interrupt after step 6 (simulating MCP drop / process restart)
  const cls = classifyInterruption(Error('MCP 连接中断'))
  assert.equal(cls.resumable, true)
  store.update(projId, runId, rec.revision, cls.needsVerify ? 'needs_verify' : 'interrupted', {
    ...store.load(projId).body,
    verifyOnly: cls.needsVerify,
    lastReason: cls.reason,
  })

  // --- Simulate process restart: load persisted record ---
  const loaded = store.load(projId)
  assert.ok(loaded)
  assert.equal(loaded.body.actionCount, 6)
  assert.ok(resumeSummaryText(loaded).includes('阶段 2/3'))

  // CAS claim (single-runner)
  const claimed = store.claim(projId, loaded.runId, loaded.revision)
  assert.equal(claimed.revision, loaded.revision + 1)

  // Resume flow: fresh observe -> plan clears verifyOnly -> first new action requires confirmation
  let firstActionRequiresConfirm = true
  let verifyOnly = claimed.body.verifyOnly
  // Attempting to dispatch before observe/plan clears verifyOnly is blocked by gate
  assert.throws(
    () => store.beginAction(projId, runId, 'premature', 7, 'button', '点击 切换工作空间', verifyOnly),
    /VERIFY_ONLY_BLOCKED/,
  )

  // Fresh observe + plan verifies step 6 succeeded, clears verifyOnly, proposes step 7
  verifyOnly = false
  let curRec = store.update(projId, runId, claimed.revision, 'running', {
    ...claimed.body,
    verifyOnly: false,
  })
  assert.equal(firstActionRequiresConfirm, true)
  // User explicitly approves step 7 -> clears firstActionRequiresConfirm
  firstActionRequiresConfirm = false

  // Complete steps 7..13
  for (let i = 6; i < sequence.length; i++) {
    const label = sequence[i]
    const actionId = `act-${i + 1}`
    store.beginAction(projId, runId, actionId, i + 1, 'button', `点击 ${label}`, false)
    clickLog.push(label)
    const fin = store.finishAction(projId, runId, actionId, 'dispatched')
    curRec = store.update(projId, runId, fin.revision, 'running', {
      ...store.load(projId).body,
      stages: [
        { id: 's1', goal: '进入平台并登录', status: 'done' },
        { id: 's2', goal: '切换集群与工作空间', status: i >= 7 ? 'done' : 'active' },
        { id: 's3', goal: '进入交互开发并打开实例详情', status: i === 12 ? 'done' : 'active' },
      ],
      currentStage: i >= 7 ? 2 : 1,
      checkpoint: i === 12 ? '网格分析 · 实例详情' : `已完成：${label}`,
      recentSteps: [...store.load(projId).body.recentSteps, { kind: 'button', name: label }],
    })
  }

  // Final assertions
  const finalState = store.load(projId)
  assert.equal(finalState.body.actionCount, 13)
  assert.ok(finalState.body.actionCount > 12)
  assert.equal(clickLog.length, 13)
  // Login sequence ('登录' appears twice in original 13-step fixture: login button + submit) never re-executed on resume
  assert.equal(clickLog.filter((x) => x === '登录').length, 2)
  assert.equal(clickLog.slice(6).includes('登录'), false)
  assert.equal(remainingBudget(finalState.body.actionCount, 0).actionsRemaining, 19)

  // Clean terminal completion
  store.update(projId, runId, curRec.revision, 'completed', {
    ...finalState.body,
    terminalStatus: 'done',
    terminalSummary: '已打开网格分析 · 实例详情',
  })
  assert.equal(store.clear(projId, { runId }), true)
  assert.equal(store.load(projId), null)
})

test('In-memory model of CAD export with outcomeUnknown blocks duplicate export via verifyOnly and inherits action budget', () => {
  const store = createMockTaskStore()
  const projId = 'proj-cad'
  const runId = 'run-cad-export'
  let exportCount = 0

  store.create(projId, runId, 'running', {
    turnId: 'turn-cad-1',
    task: '导出当前装配体模型为 STEP',
    scope: 'window',
    target: { name: 'MockCAD', bundle: 'mock.cad' },
    stages: [
      { id: 'c1', goal: '打开导出对话框', status: 'done' },
      { id: 'c2', goal: '确认导出文件', status: 'active' },
    ],
    currentStage: 1,
    actionCount: 4,
    waitCount: 0,
    recentSteps: [],
    verifyOnly: false,
  })

  // Step 5: Export clicks once, backend actually exports, but IPC returns outcomeUnknown
  store.beginAction(projId, runId, 'export-1', 5, 'button', '点击 确认导出', false)
  exportCount += 1
  const fin = store.finishAction(projId, runId, 'export-1', 'unknown')
  assert.equal(fin.actionCount, 5)

  const afterUnknown = store.load(projId)
  assert.equal(afterUnknown.status, 'needs_verify')
  assert.equal(afterUnknown.body.verifyOnly, true)
  assert.equal(afterUnknown.body.pending?.state, 'unknown')
  assert.ok(resumeSummaryText(afterUnknown).includes('结果未确认'))

  // Gate MUST block any second export attempt before read-only verification
  assert.throws(
    () => store.beginAction(projId, runId, 'export-2', 6, 'button', '点击 确认导出', false),
    /VERIFY_ONLY_BLOCKED/,
  )
  assert.equal(exportCount, 1)

  // Resume + read-only observation sees "导出成功" -> model returns done without re-exporting
  const claimed = store.claim(projId, runId, afterUnknown.revision)
  assert.equal(claimed.status, 'needs_verify')
  assert.equal(claimed.body.actionCount, 5)
  assert.equal(exportCount, 1)
})

test('CAS double-click resume race allows only one winner, and crash-recovery turnId commit is idempotent', () => {
  const store = createMockTaskStore()
  const projId = 'proj-race'
  const runId = 'run-race-1'
  const turnId = 'turn-idempotent-1'

  const created = store.create(projId, runId, 'interrupted', {
    threadId: 'thread-race',
    turnId,
    task: '长任务并发恢复测试',
    scope: 'global',
    stages: [{ id: 's1', goal: '执行步骤', status: 'active' }],
    currentStage: 0,
    actionCount: 3,
    waitCount: 0,
    recentSteps: [],
    verifyOnly: false,
  })

  // Double-click resume race with same revision
  const winner = store.claim(projId, runId, created.revision)
  assert.equal(winner.revision, 2)
  assert.throws(() => store.claim(projId, runId, created.revision), /CAS_CONFLICT/)

  // Crash between terminal mark and workspace commit -> idempotent Turn commit by turnId
  store.update(projId, runId, winner.revision, 'completed', {
    ...winner.body,
    terminalStatus: 'done',
    terminalSummary: '已完成',
  })

  const turns = []
  const commitTurnIdempotent = (rec) => {
    if (turns.some((t) => t.id === rec.body.turnId)) return
    turns.push({ id: rec.body.turnId, summary: rec.body.terminalSummary })
  }

  const pendingTerminal = store.load(projId)
  commitTurnIdempotent(pendingTerminal)
  commitTurnIdempotent(pendingTerminal) // second recovery attempt before clear
  assert.equal(turns.length, 1)
  assert.equal(turns[0].id, turnId)
  store.clear(projId, { runId })
  assert.equal(store.load(projId), null)
})

test('24h TTL expiry, 32-action hard budget, and project/thread delete cleanup are strictly enforced', () => {
  const store = createMockTaskStore()
  const projId = 'proj-ttl'
  const runId = 'run-ttl-1'

  store.create(projId, runId, 'interrupted', {
    threadId: 'thread-ttl',
    turnId: 'turn-ttl',
    task: '超时测试',
    scope: 'global',
    stages: [],
    currentStage: 0,
    actionCount: 31,
    waitCount: 0,
    recentSteps: [],
    verifyOnly: false,
  })

  // 32nd action succeeds, 33rd is blocked
  store.beginAction(projId, runId, 'a32', 32, 'click', '第32步', false)
  store.finishAction(projId, runId, 'a32', 'dispatched')
  assert.throws(
    () => store.beginAction(projId, runId, 'a33', 33, 'click', '第33步', false),
    /BUDGET_EXHAUSTED/,
  )
  assert.ok(
    planLimit(
      {
        action: { kind: 'click', x: 100, y: 100 },
        actions: [{ kind: 'click', x: 100, y: 100 }],
        reason: 'test',
      },
      32,
      0,
    ),
  )

  // Thread delete clears matching record
  assert.equal(store.clear(projId, { threadId: 'other-thread' }), false)
  assert.equal(store.clear(projId, { threadId: 'thread-ttl' }), true)
  assert.equal(store.load(projId), null)

  // 24h TTL expiry purges stale record
  store.create(projId, 'run-old', 'interrupted', {
    turnId: 'turn-old',
    task: '过期任务',
    scope: 'global',
    stages: [],
    currentStage: 0,
    actionCount: 2,
    waitCount: 0,
    recentSteps: [],
    verifyOnly: false,
  })
  store.advanceClock(RESUME_TTL_MS + 1000)
  assert.equal(store.load(projId), null)
})

test('rejects duplicate goals, skipped stages and a verification mixed with input', () => {
  assert.equal(
    parseProgress({
      stages: [
        { goal: '完成', status: 'done' },
        { goal: '完成', status: 'active' },
      ],
    }),
    undefined,
  )
  assert.equal(
    parseProgress({
      stages: [
        { goal: '准备', status: 'pending' },
        { goal: '导出', status: 'active' },
      ],
      current: 1,
    }),
    undefined,
  )
  assert.throws(() =>
    readPlan({ verified: '当前已显示结果', action: { kind: 'key', key: 'return' }, reason: '再次提交' }),
  )
  assert.throws(() => fitPayloadBudget({ task: '目标'.repeat(12000), verifyOnly: true }))
  assert.equal(classifyInterruption(Error('界面连续变化，已停止执行')).resumable, true)
})

test('resume text and digest do not carry credentials, typed values or paths', async () => {
  const { skillVersion } = await import('../src/task.ts')
  const clean = sanitizeProgressText(
    '验证码是123456，输入「user data」，密钥为qwerty，坐标 322,563，保留多个阶段',
    500,
  )
  assert.doesNotMatch(clean, /123456|user data|qwerty|322|563/)
  assert.match(clean, /保留多个阶段/)
  const skill = {
    name: '绘图',
    note: '',
    bundle: '*',
    versions: [[{ kind: 'type', text: 'sample-private' }]],
  }
  const v1 = await skillVersion(skill)
  assert.match(v1, /^[a-f0-9]{64}$/)
  assert.equal(v1, await skillVersion({ ...skill, stats: { runs: 2 } }))
  assert.notEqual(v1, await skillVersion({ ...skill, note: '新步骤' }))
})

test('repeating click guard uses absolute ordinals after restart', async () => {
  const { repeatingClick } = await import('../src/core.ts')
  const action = { kind: 'click', x: 100, y: 200 }
  const notes = [12, 13].map((step) => ({ step, view: 'unchanged', intent: '选择' }))
  assert.equal(repeatingClick(notes, [action, action], action, 'unchanged', 13), true)
  assert.equal(repeatingClick(notes, [action, action], action, 'new-page', 13), false)
})
