import { sanitizeSemanticSteps } from './skill.ts'
export type Target = {
  pid: number
  id: number
  name: string
  bundle: string
  width: number
  height: number
  icon?: string
}
export type Frame = {
  observationId?: string
  viewStamp?: string
  unbound?: boolean
  data?: string
  mimeType: string
  hints?: string
  bytes?: number
  hintCount?: number
}
export type ButtonHint = { name: string; rect: [number, number, number, number] }
export type Step =
  | { kind: 'button'; name: string }
  | { kind: 'click'; x: number; y: number }
  | { kind: 'scroll'; x: number; y: number; delta: number }
  | { kind: 'type'; text: string }
  | { kind: 'key'; key: string }
  | { kind: 'switch'; app: string }
export type ReasoningEffort = 'off' | 'low' | 'high'
export type Skill = {
  id: string
  name: string
  bundle: string
  note: string
  versions: Step[][]
  approved: boolean
  experienceId?: string
  schemaVersion?: 2
  scope?: 'global' | 'window'
  applications?: string[]
  semanticSteps?: import('./skill.ts').SemanticStep[]
  stats?: { runs: number; successes: number; lastRunAt?: number }
}
export type Turn = {
  id: string
  at: number
  task: string
  revisions?: string[]
  app?: string
  steps: Step[]
  actionCount?: number
  status: 'done' | 'blocked' | 'stopped' | 'error'
  summary: string
}
export type Thread = {
  id: string
  title: string
  updatedAt: number
  turns: Turn[]
}
export type Project = {
  id: string
  name: string
  standalone?: boolean
  allowed: string
  prompt: string
  knowledge: string
  skills: Skill[]
  history: { at: number; task: string; detail: string }[]
  threads?: Thread[]
  learning?: boolean
  experiences?: import('./experience.ts').Experience[]
}
export type Workspace = { current: string; projects: Project[] }
export const keys = ['tab', 'return', 'escape', 'space', 'up', 'down', 'left', 'right']
export const MAX_BATCH_ACTIONS = 5
export const MAX_TASK_ACTIONS = 32
export const MAX_TASK_WAITS = 4
export const MAX_SKILL_STEPS = 100
export const uid = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')
export function project(name: string): Project {
  return {
    id: uid(),
    name,
    allowed: '',
    prompt:
      '仅操作用户选择的窗口。根据截图判断下一步，每步后检查结果。遇到敏感信息、不可逆操作或不确定的目标时停止。',
    knowledge: '',
    skills: [],
    history: [],
  }
}
export function checkText(value: unknown, max = 100) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.length > max ||
    /[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/.test(value)
  )
    throw Error('请检查文字长度，禁止空白与控制字符')
  return value.trim()
}
const token = /\{\{([\w\u4e00-\u9fff]+)\}\}/g
export function validate(steps: unknown, template = false): Step[] {
  if (!Array.isArray(steps) || !steps.length || steps.length > MAX_SKILL_STEPS)
    throw Error('技能步数须为 1–' + MAX_SKILL_STEPS)
  return steps.map((s) => {
    if (s && typeof s === 'object' && !Array.isArray(s)) {
      const only = (...fields: string[]) => Object.keys(s).every((k) => k === 'kind' || fields.includes(k))
      const point = [s.x, s.y].every((n) => Number.isInteger(n) && n >= 0 && n <= 999)
      if (s.kind === 'button' && only('name')) return { kind: 'button', name: checkText(s.name) }
      if (s.kind === 'switch' && only('app')) return { kind: 'switch', app: checkText(s.app) }
      if (s.kind === 'click' && point && only('x', 'y')) return { kind: 'click', x: s.x, y: s.y }
      if (
        s.kind === 'scroll' &&
        point &&
        Number.isInteger(s.delta) &&
        s.delta &&
        Math.abs(s.delta) <= 10 &&
        only('x', 'y', 'delta')
      )
        return { kind: 'scroll', x: s.x, y: s.y, delta: s.delta }
      if (s.kind === 'key' && keys.includes(s.key) && only('key')) return { kind: 'key', key: s.key }
      if (s.kind === 'type' && only('text')) {
        checkText(s.text, 300)
        if (/\{\{|\}\}/.test(template ? s.text.replace(token, '') : s.text))
          throw Error('请检查 {{参数}} 或填写参数值')
        return { kind: 'type', text: s.text }
      }
    }
    throw Error('无效动作。请检查按键、0–999 坐标和滚动行数（±1–10）')
  })
}
export function params(steps: Step[]) {
  return [
    ...new Set(
      steps.flatMap((s) => (s.kind === 'type' ? Array.from(s.text.matchAll(token), (m) => m[1]) : [])),
    ),
  ]
}
export function bind(steps: Step[], values: Record<string, string>) {
  return validate(
    steps.map((s) =>
      s.kind === 'type'
        ? { kind: 'type', text: s.text.replace(token, (_, k) => checkText(values[k], 300)) }
        : s,
    ),
  )
}
export function describe(step: Step, redact = false) {
  switch (step.kind) {
    case 'type':
      return redact ? '输入文字（已隐藏）' : '输入「' + step.text + '」'
    case 'key':
      return '按键 ' + step.key
    case 'button':
      return redact ? '按名称点击按钮' : '点击按钮「' + step.name + '」'
    case 'switch':
      return '切换应用「' + step.app + '」'
    case 'click':
      return '点击 (' + step.x + ', ' + step.y + ')'
    case 'scroll':
      return (
        '在 (' +
        step.x +
        ', ' +
        step.y +
        ') 向' +
        (step.delta > 0 ? '上' : '下') +
        '滚动 ' +
        Math.abs(step.delta) +
        ' 行'
      )
  }
}
export function stepDelayMs(step: Step, hasNextInBatch = false): number {
  switch (step.kind) {
    case 'type':
      return hasNextInBatch ? 25 : 40
    case 'key':
      return step.key === 'return' ? (hasNextInBatch ? 95 : 120) : hasNextInBatch ? 25 : 40
    case 'scroll':
      return hasNextInBatch ? 60 : 80
    case 'click':
    case 'button':
      return hasNextInBatch ? 85 : 120
    case 'switch':
      return 180
  }
}
export function selectReasoningEffort(opts: {
  failures?: number
  history: Step[]
  hasSkill?: boolean
}): ReasoningEffort {
  const failures = opts.failures ?? 0
  if (failures >= 2) return 'high'
  const h = opts.history
  if (h.length >= 3) {
    const a = JSON.stringify(h[h.length - 1])
    const b = JSON.stringify(h[h.length - 2])
    const c = JSON.stringify(h[h.length - 3])
    if (a === b && b === c) return 'high'
  }
  if (failures === 1) return 'low'
  if (h.length >= 2) {
    const a = JSON.stringify(h[h.length - 1])
    const b = JSON.stringify(h[h.length - 2])
    if (a === b) return 'low'
  }
  if (!opts.hasSkill && h.length >= 6) return 'low'
  return 'off'
}
// A recording hint is advisory. Persist a label only after explicit selection.
export function suggestButton(step: Step, buttons: ButtonHint[]) {
  if (step.kind !== 'click') return
  const hits = buttons.filter(
    ({ rect: [x, y, w, h] }) => step.x >= x && step.y >= y && step.x + 1 <= x + w && step.y + 1 <= y + h,
  )
  if (hits.length === 1 && buttons.filter((b) => b.name === hits[0].name).length === 1) return hits[0].name
}
export function point(x: number, y: number) {
  const scaled = (n: number) => Math.min(999, Math.max(0, Math.floor(n * 1000)))
  return { x: scaled(x), y: scaled(y) }
}
export function localTask(text: string): Step {
  const value = text.trim()
  if (value.startsWith('点击按钮')) return validate([{ kind: 'button', name: value.slice(4) }])[0]
  const click = value.match(/^点击\s*(\d{1,3})[,， ]+\s*(\d{1,3})$/)
  const scroll = value.match(/^向(上|下)滚动\s*(\d{1,2})\s*行?$/)
  if (click) return { kind: 'click', x: +click[1], y: +click[2] }
  if (scroll)
    return validate([
      { kind: 'scroll', delta: Number(scroll[2]) * (scroll[1] === '上' ? 1 : -1), x: 500, y: 500 },
    ])[0]
  if (/^输入\s*.+/.test(value)) return validate([{ kind: 'type', text: value.slice(2).trim() }])[0]
  if (/^按/.test(value))
    return validate([{ kind: 'key', key: value.replace(/^按键?\s*/, '').toLowerCase() }])[0]
  throw Error(
    '本地指令支持「点击按钮 确定」「点击 500,500」「输入 测试」「按 tab」「向下滚动 3 行」。自然语言任务请选择 DeepSeek Flash。',
  )
}
export type Decision =
  | { action: Step; actions: Step[]; reason: string; checkpoint?: string }
  | { wait: string }
  | { verified: string }
  | { done: string }
  | { blocked: string }
export function decision(input: unknown): Decision {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('无法识别模型返回')
  const v = input as Record<string, unknown>
  const keysList = Object.keys(v)
  if (keysList.length === 1) {
    if (v.verified) return { verified: checkText(v.verified, 200) }
    if (v.wait) return { wait: checkText(v.wait, 200) }
    if (v.done) return { done: checkText(v.done, 500) }
    if (v.blocked) return { blocked: checkText(v.blocked, 500) }
  }
  const hasAction = 'action' in v && v.action !== undefined
  const hasActions = 'actions' in v && v.actions !== undefined
  if (hasAction && hasActions) throw Error('模型不能同时返回 action 和 actions')
  if (hasAction && keysList.every((k) => k === 'action' || k === 'reason' || k === 'checkpoint')) {
    const step = validate([v.action])[0]
    const reason = checkText(v.reason, 500)
    const checkpoint = v.checkpoint !== undefined ? checkText(v.checkpoint, 200) : undefined
    return { action: step, actions: [step], reason, ...(checkpoint ? { checkpoint } : {}) }
  }
  if (hasActions && keysList.every((k) => k === 'actions' || k === 'reason' || k === 'checkpoint')) {
    if (!Array.isArray(v.actions) || v.actions.length < 1 || v.actions.length > MAX_BATCH_ACTIONS)
      throw Error(`动作序列必须包含 1–${MAX_BATCH_ACTIONS} 个有效步骤`)
    // Validate even the discarded tail. Only text and keyboard input may follow
    // the first action, and only while the interaction stays within a form.
    const batch = validate(v.actions)
    const boundary = batch.findIndex((step, i) => {
      if (!i) return false
      const prev = batch[i - 1]
      return (
        (step.kind !== 'type' && step.kind !== 'key') ||
        !(prev.kind === 'click' || prev.kind === 'type' || (prev.kind === 'key' && prev.key === 'tab'))
      )
    })
    const steps = boundary < 0 ? batch : batch.slice(0, boundary)
    const reason = checkText(v.reason, 500)
    const checkpoint = v.checkpoint !== undefined ? checkText(v.checkpoint, 200) : undefined
    return { action: steps[0], actions: steps, reason, ...(checkpoint && boundary < 0 ? { checkpoint } : {}) }
  }
  throw Error('需要模型返回有效动作或明确的结束状态')
}
export function parseModelJson(raw: string): unknown {
  const trimmed = raw.trim()
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)```$/i)
  try {
    return JSON.parse(fenced ? fenced[1] : trimmed)
  } catch {
    throw Error('模型未返回完整的 JSON，已停止执行')
  }
}
// Never split a form submission at the budget boundary. The final observation
// may confirm success but cannot authorize any further input.
export function planLimit(plan: Decision, completed: number, waits: number) {
  if (!('actions' in plan || 'wait' in plan)) return
  const left = MAX_TASK_ACTIONS - completed
  if (left <= 0) return '已执行 ' + completed + ' 步，仍未确认完成。请核对当前窗口后继续。'
  if ('actions' in plan && plan.actions.length > left) return '剩余步数不足以执行整组操作，已在操作前停止。'
  if ('wait' in plan && waits >= MAX_TASK_WAITS) return '多次等待后仍未就绪，请检查窗口。'
}
export type PlanNote = { step: number; intent: string; view?: string }
// Identical coordinates on different pages are common in multi-stage sign-in.
// Only guard a third identical pointer action on a byte-for-byte stable view.
export function repeatingClick(
  notes: PlanNote[],
  history: Step[],
  action: Step,
  view?: string,
  actionCount = history.length,
) {
  if (!view || (action.kind !== 'click' && action.kind !== 'button') || notes.length < 2) return false
  return notes.slice(-2).every((note, i) => {
    const index = history.length - 2 + i
    const prev = history[index]
    return (
      note.step === actionCount - 1 + i &&
      note.view === view &&
      prev &&
      (action.kind === 'button'
        ? prev.kind === 'button' && prev.name === action.name
        : prev.kind === 'click' && prev.x === action.x && prev.y === action.y)
    )
  })
}
export function noteDispatch(notes: PlanNote[], step: number, intent: string, view?: string) {
  notes.push({ step, intent: intent.slice(0, 140), ...(view ? { view } : {}) })
  if (notes.length > 6) notes.shift()
}
export function context(
  p: Project,
  task: string,
  target: Target | undefined,
  completed: Step[],
  skill?: Skill,
  opts?: {
    globalMode?: boolean
    windows?: Target[]
    recentAttempts?: PlanNote[]
    waits?: number
    actionCount?: number
    priorTurns?: { task: string; summary: string }[]
    checkpoint?: string
    reasoningEffort?: ReasoningEffort
    revisions?: string[]
    taskProgress?: Record<string, unknown>
    verifyOnly?: boolean
  },
) {
  const revisionText = (opts?.revisions ?? []).join(' ')
  const words = (task + ' ' + revisionText).toLowerCase().match(/[a-z0-9_]+|[\u4e00-\u9fff]/g) ?? []
  const knowledge = p.knowledge
    .split('\n')
    .map((line) => ({ line, score: words.filter((w) => line.toLowerCase().includes(w)).length }))
    .filter((s) => s.score)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .map((s) => s.line.slice(0, 400))
  if (
    skill &&
    (!skill.approved ||
      (!opts?.globalMode && skill.bundle !== '*' && (!target || skill.bundle !== target.bundle)))
  )
    throw Error('技能未审核或与目标应用不符')
  const seenWins = new Set<string>()
  const compactWins = (opts?.windows ?? [])
    .filter((w) => {
      const k = `${w.bundle}|${w.name}`
      if (seenWins.has(k)) return false
      seenWins.add(k)
      return true
    })
    .slice(0, 25)
    .map((w) => ({
      name: w.name,
      bundle: w.bundle,
      width: w.width,
      height: w.height,
    }))
  const revisions = (opts?.revisions ?? [])
    .map((r) => r.trim())
    .filter(Boolean)
    .slice(-6)
  const usedActions = Math.max(completed.length, opts?.actionCount ?? 0)
  return {
    task,
    application: target ? target.name : '未绑定窗口（全局自动模式）',
    prompt: p.prompt,
    knowledge,
    completed: completed.slice(-MAX_TASK_ACTIONS),
    ...(opts?.recentAttempts?.length
      ? { recentAttempts: opts.recentAttempts.slice(-6).map(({ step, intent }) => ({ step, intent })) }
      : {}),
    actionsRemaining: Math.max(0, MAX_TASK_ACTIONS - usedActions),
    waitsRemaining: Math.max(0, MAX_TASK_WAITS - (opts?.waits ?? 0)),
    ...(revisions.length ? { revisions } : {}),
    ...(opts?.checkpoint ? { checkpoint: opts.checkpoint } : {}),
    ...(opts?.taskProgress ? { taskProgress: opts.taskProgress } : {}),
    ...(opts?.verifyOnly ? { verifyOnly: true } : {}),
    ...(opts?.reasoningEffort ? { reasoningEffort: opts.reasoningEffort } : {}),
    ...(opts?.priorTurns?.length ? { conversationHistory: opts.priorTurns.slice(-3) } : {}),
    ...(opts?.globalMode
      ? {
          globalMode: true,
          availableWindows: compactWins,
        }
      : {}),
    demonstration: skill
      ? {
          name: skill.name,
          bundle: skill.bundle,
          note: skill.note,
          steps: skill.versions.at(-1),
          ...(skill.semanticSteps?.length
            ? { intents: skill.semanticSteps.map((s) => s.intent).slice(0, MAX_SKILL_STEPS) }
            : {}),
        }
      : undefined,
  }
}
export function pack(p: Project, withContext: boolean) {
  return {
    format: 'teachdesk/2',
    name: p.name,
    ...(withContext ? { prompt: p.prompt, knowledge: p.knowledge } : {}),
    skills: p.skills
      .filter((s) => !s.experienceId || s.approved)
      .map(({ bundle, name, versions, note, schemaVersion, scope, applications, semanticSteps }) => ({
        bundle,
        name,
        versions,
        note,
        ...(schemaVersion ? { schemaVersion } : {}),
        ...(scope ? { scope } : {}),
        ...(applications?.length ? { applications } : {}),
        ...(semanticSteps?.length
          ? {
              semanticSteps: semanticSteps.map(
                ({ id, intent, target, expected, verifyButton, confidence, manualDescription }) => ({
                  id,
                  intent,
                  ...(target ? { target } : {}),
                  ...(expected ? { expected } : {}),
                  ...(verifyButton ? { verifyButton } : {}),
                  ...(confidence ? { confidence } : {}),
                  ...(manualDescription ? { manualDescription } : {}),
                }),
              ),
            }
          : {}),
      })),
  }
}
export function unpack(raw: any): Project {
  if (raw?.format !== 'teachdesk/2' || !Array.isArray(raw.skills) || raw.skills.length > 100)
    throw Error('请选择新版 TeachDesk 项目包（最多 100 个技能）')
  const p = project(checkText(raw.name))
  if (typeof raw.prompt === 'string') p.prompt = raw.prompt.slice(0, 4000)
  if (typeof raw.knowledge === 'string') p.knowledge = raw.knowledge.slice(0, 30000)
  p.skills = raw.skills.map((s: any) => {
    if (!Array.isArray(s?.versions) || !s.versions.length || s.versions.length > 30)
      throw Error('技能修改记录无效')
    const versions = s.versions.map((v: unknown) => validate(v, true))
    const latest = versions[versions.length - 1]
    const apps = Array.isArray(s.applications)
      ? s.applications
          .filter(
            (a: unknown): a is string => typeof a === 'string' && a.trim().length > 0 && a.length <= 120,
          )
          .slice(0, 12)
      : undefined
    const semanticSteps = sanitizeSemanticSteps(s.semanticSteps, latest)
    return {
      id: uid(),
      name: checkText(s.name),
      bundle: checkText(s.bundle, 255),
      approved: false,
      note: typeof s.note === 'string' ? s.note.slice(0, 500) : '',
      versions,
      ...(s.schemaVersion === 2 || semanticSteps ? { schemaVersion: 2 as const } : {}),
      ...(s.scope === 'global' || s.scope === 'window' ? { scope: s.scope } : {}),
      ...(apps?.length ? { applications: apps } : {}),
      ...(semanticSteps ? { semanticSteps } : {}),
    }
  })
  return p
}
