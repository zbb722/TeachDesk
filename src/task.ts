import { MAX_TASK_ACTIONS, MAX_TASK_WAITS, type Decision, type Step, type Skill } from './core.ts'

export const MAX_STAGES = 6
export const MAX_STAGE_GOAL = 80
export const MAX_STAGE_EVIDENCE = 120
export const MAX_PROGRESS_CHECKPOINT = 160
export const MAX_RECENT_STEPS = 16
export const RESUME_TTL_MS = 24 * 60 * 60 * 1000
export const MAX_PAYLOAD_BYTES = 56_000

export type StageStatus = 'pending' | 'active' | 'done' | 'blocked'

export type Stage = {
  id: string
  goal: string
  status: StageStatus
  evidence?: string
}

export type TaskProgress = {
  stages: Stage[]
  current: number
  checkpoint?: string
}

export type PendingEffectState = 'prepared' | 'dispatched' | 'unknown'

export type PendingEffect = {
  actionId: string
  ordinal: number
  kind: string
  summary: string
  state: PendingEffectState
  at: number
}

export type TaskResumeStatus =
  'running' | 'paused' | 'interrupted' | 'needs_verify' | 'completed' | 'failed' | 'abandoned'

export type TaskResumeBody = {
  threadId?: string
  turnId: string
  task: string
  revisions?: string[]
  scope: 'global' | 'window'
  target?: { name: string; bundle: string }
  skillId?: string
  skillVersion?: string
  redacted?: boolean
  stages: Stage[]
  currentStage: number
  checkpoint?: string
  actionCount: number
  waitCount: number
  recentSteps: Step[]
  recentKinds?: string[]
  pending?: PendingEffect
  verifyOnly: boolean
  lastReason?: string
  terminalStatus?: 'done' | 'blocked' | 'stopped' | 'error'
  terminalSummary?: string
}

export type TaskResumeRecord = {
  projectId: string
  runId: string
  revision: number
  status: TaskResumeStatus
  updatedAt: number
  body: TaskResumeBody
}

const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/
const CONTROL_CHARS_GLOBAL = /[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]+/g
const STAGE_ID_RE = /^[a-zA-Z0-9_-]{1,24}$/
const VALID_STAGE_STATUS = new Set<StageStatus>(['pending', 'active', 'done', 'blocked'])

const SENSITIVE_PATTERNS: RegExp[] = [
  /https?:\/\/[^\s"'，。；、]+/gi,
  /file:\/\/[^\s"'，。；、]+/gi,
  /(?:\/(?:Users|home|var|tmp|etc|opt|Library|Volumes)\/[^\s"'，。；、]+)/g,
  /[A-Za-z]:\\[^\s"'，。；、]+/g,
  /(?:密码|口令|验证码|密钥|password|passcode|api[_ -]?key|secret|token)\s*(?:是|为|is\b|[:=：]|\s)\s*["'“]?[^\s，。；、"”']+/gi,
  /(?:输入|键入|填入|type|enter)\s*["'“「][^"”'」]+["'”」]/gi,
  /(?:点击|坐标)\s*\d{1,4}\s*[,，]\s*\d{1,4}/g,
  /\bsk-[A-Za-z0-9_-]{8,}\b/g,
  /\bBearer\s+[A-Za-z0-9._-]{8,}\b/gi,
  /(?:password|passwd|pwd|token|secret|api[_-]?key|验证码|密码|口令)\s*[:=：]\s*\S+/gi,
  /\b[A-Za-z0-9_-]{28,}\b/g,
  /\(\s*\d{1,4}\s*[,，]\s*\d{1,4}\s*\)/g,
]

export function sanitizeProgressText(raw: string, maxLen: number): string {
  let text = raw.replace(CONTROL_CHARS_GLOBAL, ' ')
  for (const pattern of SENSITIVE_PATTERNS) {
    text = text.replace(pattern, '')
  }
  text = text.replace(/\s+/g, ' ').trim()
  if (text.length > maxLen) text = text.slice(0, maxLen).trim()
  return text
}

export async function skillVersion(skill: Skill) {
  const { name, note, bundle, versions, semanticSteps, scope, applications } = skill
  const fields = JSON.stringify([name, note, bundle, versions.at(-1), semanticSteps, scope, applications])
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(fields))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function sanitizeStepForResume(step: Step): Step {
  if (step.kind === 'type') {
    return { kind: 'type', text: '[已输入]' }
  }
  if (step.kind === 'button') {
    return { kind: 'button', name: sanitizeProgressText(step.name, 80) || '按钮' }
  }
  if (step.kind === 'switch') {
    return { kind: 'switch', app: sanitizeProgressText(step.app, 80) || '应用' }
  }
  return step
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

export function parseProgress(raw: unknown): TaskProgress | undefined {
  if (!isPlainObject(raw)) return undefined
  const topKeys = Object.keys(raw)
  if (!topKeys.every((k) => k === 'stages' || k === 'current' || k === 'checkpoint')) {
    return undefined
  }
  if (!Array.isArray(raw.stages) || raw.stages.length < 1 || raw.stages.length > MAX_STAGES) {
    return undefined
  }

  const seenIds = new Set<string>()
  const seenGoals = new Set<string>()
  const stages: Stage[] = []
  let activeIndex = -1

  for (let i = 0; i < raw.stages.length; i++) {
    const item = raw.stages[i]
    if (!isPlainObject(item)) return undefined
    if (!Object.keys(item).every((k) => k === 'id' || k === 'goal' || k === 'status' || k === 'evidence')) {
      return undefined
    }

    let id = `s${i + 1}`
    if (item.id !== undefined) {
      if (typeof item.id !== 'string' || !STAGE_ID_RE.test(item.id)) return undefined
      id = item.id
    }
    if (seenIds.has(id)) return undefined
    seenIds.add(id)

    if (typeof item.goal !== 'string' || CONTROL_CHARS.test(item.goal)) return undefined
    const rawGoal = item.goal.trim()
    if (!rawGoal || rawGoal.length > MAX_STAGE_GOAL) return undefined
    const goal = sanitizeProgressText(rawGoal, MAX_STAGE_GOAL)
    if (!goal || seenGoals.has(goal)) return undefined
    seenGoals.add(goal)

    if (typeof item.status !== 'string' || !VALID_STAGE_STATUS.has(item.status as StageStatus)) {
      return undefined
    }
    const status = item.status as StageStatus
    if (status === 'active') {
      if (activeIndex >= 0) return undefined
      activeIndex = i
    }

    let evidence: string | undefined
    if (item.evidence !== undefined) {
      if (typeof item.evidence !== 'string' || CONTROL_CHARS.test(item.evidence)) return undefined
      if (item.evidence.trim().length > MAX_STAGE_EVIDENCE) return undefined
      const cleanEvidence = sanitizeProgressText(item.evidence, MAX_STAGE_EVIDENCE)
      if (cleanEvidence) evidence = cleanEvidence
    }

    stages.push({ id: 's' + (i + 1), goal, status, ...(evidence ? { evidence } : {}) })
  }

  let current: number
  if (raw.current !== undefined) {
    if (
      typeof raw.current !== 'number' ||
      !Number.isInteger(raw.current) ||
      raw.current < 0 ||
      raw.current >= stages.length
    ) {
      return undefined
    }
    current = raw.current
    if (activeIndex >= 0 && current !== activeIndex) return undefined
    if (stages[current].status === 'done' && stages.some((s) => s.status !== 'done')) {
      return undefined
    }
  } else if (activeIndex >= 0) {
    current = activeIndex
  } else {
    const nextOpen = stages.findIndex((s) => s.status === 'pending' || s.status === 'blocked')
    current = nextOpen >= 0 ? nextOpen : stages.length - 1
  }

  if (stages.some((stage, i) => i < current && stage.status !== 'done')) return undefined
  let checkpoint: string | undefined
  if (raw.checkpoint !== undefined) {
    if (typeof raw.checkpoint !== 'string' || CONTROL_CHARS.test(raw.checkpoint)) return undefined
    if (raw.checkpoint.trim().length > MAX_PROGRESS_CHECKPOINT) return undefined
    const cleanCp = sanitizeProgressText(raw.checkpoint, MAX_PROGRESS_CHECKPOINT)
    if (cleanCp) checkpoint = cleanCp
  }

  return { stages, current, ...(checkpoint ? { checkpoint } : {}) }
}

export function mergeProgress(
  previous: TaskProgress | undefined,
  incoming: TaskProgress | undefined,
): TaskProgress | undefined {
  if (!incoming) return previous
  return incoming
}

export function hasContradictoryDone(response: Decision, progress: TaskProgress | undefined): boolean {
  if (!('done' in response) || !progress || !progress.stages.length) return false
  return progress.stages.some((s) => s.status !== 'done')
}

export function remainingBudget(actionCount: number, waitCount: number) {
  const safeActions = Math.max(0, Math.floor(actionCount))
  const safeWaits = Math.max(0, Math.floor(waitCount))
  const actionsRemaining = Math.max(0, MAX_TASK_ACTIONS - safeActions)
  const waitsRemaining = Math.max(0, MAX_TASK_WAITS - safeWaits)
  return {
    actionsRemaining,
    waitsRemaining,
    exhausted: actionsRemaining <= 0,
  }
}

export function classifyInterruption(
  error: unknown,
  pending?: PendingEffect,
): { resumable: boolean; needsVerify: boolean; reason: string } {
  const raw = error instanceof Error ? error.message : String(error ?? '')
  const hasUncertainPending = !!pending && (pending.state === 'prepared' || pending.state === 'unknown')

  if (
    /已手动停止|^已停止$|已拒绝|安全限制|API Key|允许读屏|权限未开启|未授权|步数不足|仍未确认完成|重复操作/.test(
      raw,
    )
  ) {
    return {
      resumable: false,
      needsVerify: hasUncertainPending,
      reason: sanitizeProgressText(raw, 120) || '任务已停止',
    }
  }

  if (
    hasUncertainPending ||
    /超时|连接中断|MCP|重新连接|目标窗口已关闭|失焦|界面连续变化|未确认|网络|退出/.test(raw)
  ) {
    return {
      resumable: true,
      needsVerify: hasUncertainPending || /未确认|超时|连接中断/.test(raw),
      reason: sanitizeProgressText(raw, 120) || '任务意外中断，可继续执行',
    }
  }

  return {
    resumable: true,
    needsVerify: hasUncertainPending,
    reason: sanitizeProgressText(raw, 120) || '任务中断，可继续执行',
  }
}

export function activeStageLabel(progress: TaskProgress | undefined): string {
  if (!progress || !progress.stages.length) return ''
  const idx = Math.min(Math.max(0, progress.current), progress.stages.length - 1)
  const stage = progress.stages[idx]
  if (!stage) return ''
  return `阶段 ${idx + 1}/${progress.stages.length} · ${stage.goal}`
}

export function resumeSummaryText(record: TaskResumeRecord): string {
  const body = record.body
  const stage = body.stages[body.currentStage]
  const doneCount = body.stages.filter((s) => s.status === 'done').length
  if (body.pending) {
    return `上一步「${body.pending.summary}」结果未确认，继续前将先核对当前界面`
  }
  if (body.verifyOnly && !stage) return '请核对当前界面后继续'
  if (stage) {
    return `${body.verifyOnly ? '待核对' : '已到达'}阶段 ${body.currentStage + 1}/${body.stages.length}（${stage.goal}）`
  }
  if (body.checkpoint) {
    return `已到达：${body.checkpoint}`
  }
  if (doneCount > 0) {
    return `已完成 ${doneCount} 个阶段，已执行 ${body.actionCount} 步`
  }
  return `已执行 ${body.actionCount} 步，可继续任务`
}

export function buildResumeContext(
  progress: TaskProgress | undefined,
  opts?: {
    pending?: PendingEffect
    verifyOnly?: boolean
    resumed?: boolean
    actionCount?: number
  },
): Record<string, unknown> | undefined {
  if (!progress && !opts?.pending && !opts?.verifyOnly && !opts?.resumed) return undefined
  const out: Record<string, unknown> = {}
  if (progress) {
    out.stages = progress.stages.map(({ id, goal, status, evidence }) => ({
      id,
      goal,
      status,
      ...(evidence ? { evidence } : {}),
    }))
    out.current = progress.current
    if (progress.checkpoint) out.checkpoint = progress.checkpoint
  }
  if (opts?.pending) {
    out.pendingEffect = {
      kind: opts.pending.kind,
      summary: sanitizeProgressText(opts.pending.summary, 100),
      state: opts.pending.state,
    }
  }
  if (opts?.verifyOnly) out.verifyOnly = true
  if (opts?.resumed) out.resumed = true
  if (typeof opts?.actionCount === 'number') out.actionCount = opts.actionCount
  return out
}

const encoder = new TextEncoder()

export function utf8Bytes(value: unknown): number {
  return encoder.encode(JSON.stringify(value)).length
}

/**
 * Enforces a hard UTF-8 byte budget for the planner payload while strictly preserving
 * task, revisions, taskProgress, verifyOnly, remaining budgets, and safety fields.
 */
export function fitPayloadBudget<T extends Record<string, unknown>>(
  payload: T,
  maxBytes = MAX_PAYLOAD_BYTES,
): T {
  const clone: Record<string, unknown> = { ...payload }
  if (utf8Bytes(clone) <= maxBytes) return clone as T

  // 1. Drop conversation history oldest-first.
  if (Array.isArray(clone.conversationHistory)) {
    const list = [...clone.conversationHistory]
    while (list.length && utf8Bytes({ ...clone, conversationHistory: list }) > maxBytes) {
      list.shift()
    }
    if (list.length) clone.conversationHistory = list
    else delete clone.conversationHistory
  }
  if (utf8Bytes(clone) <= maxBytes) return clone as T

  // 2. Drop recalled experiences.
  if (Array.isArray(clone.experiences)) {
    const list = [...clone.experiences]
    while (list.length && utf8Bytes({ ...clone, experiences: list }) > maxBytes) {
      list.pop()
    }
    if (list.length) clone.experiences = list
    else delete clone.experiences
  }
  if (utf8Bytes(clone) <= maxBytes) return clone as T

  // 3. Trim knowledge snippets.
  if (Array.isArray(clone.knowledge)) {
    const list = [...clone.knowledge]
    while (list.length && utf8Bytes({ ...clone, knowledge: list }) > maxBytes) {
      list.pop()
    }
    clone.knowledge = list
  }
  if (utf8Bytes(clone) <= maxBytes) return clone as T

  // 4. Trim recentAttempts oldest-first.
  if (Array.isArray(clone.recentAttempts)) {
    const list = [...clone.recentAttempts]
    while (list.length && utf8Bytes({ ...clone, recentAttempts: list }) > maxBytes) {
      list.shift()
    }
    if (list.length) clone.recentAttempts = list
    else delete clone.recentAttempts
  }
  if (utf8Bytes(clone) <= maxBytes) return clone as T

  // 5. Trim completed steps oldest-first (keeping latest 6 if possible).
  if (Array.isArray(clone.completed)) {
    const list = [...clone.completed]
    while (list.length > 6 && utf8Bytes({ ...clone, completed: list }) > maxBytes) {
      list.shift()
    }
    while (list.length && utf8Bytes({ ...clone, completed: list }) > maxBytes) {
      list.shift()
    }
    clone.completed = list
  }
  if (utf8Bytes(clone) <= maxBytes) return clone as T

  // 6. Trim availableWindows list.
  if (Array.isArray(clone.availableWindows)) {
    const list = [...clone.availableWindows]
    while (list.length > 5 && utf8Bytes({ ...clone, availableWindows: list }) > maxBytes) {
      list.pop()
    }
    clone.availableWindows = list
  }
  if (utf8Bytes(clone) <= maxBytes) return clone as T

  // 7. Trim demonstration details if present.
  if (isPlainObject(clone.demonstration)) {
    const demo = { ...clone.demonstration }
    if (Array.isArray(demo.intents)) delete demo.intents
    if (typeof demo.note === 'string' && demo.note.length > 160) {
      demo.note = demo.note.slice(0, 160)
    }
    clone.demonstration = demo
  }
  if (utf8Bytes(clone) <= maxBytes) return clone as T

  // 8. Trim prompt last (never drop task, revisions, taskProgress, verifyOnly, budgets).
  if (typeof clone.prompt === 'string' && clone.prompt.length > 800) {
    clone.prompt = clone.prompt.slice(0, 800)
  }

  if (utf8Bytes(clone) > maxBytes) throw Error('任务上下文过长，请精简任务或提示词')
  return clone as T
}
