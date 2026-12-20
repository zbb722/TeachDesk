// Unified execution state machine, scope/target resolution, and user-friendly error classification.
import type { Skill, Step } from './core.ts'

export type ExecutionScope = 'global' | 'window'
export type SessionState = 'idle' | 'connecting' | 'ready' | 'recovering' | 'disconnected'
export type RunPhase =
  | 'idle'
  | 'preparing'
  | 'running'
  | 'awaiting_approval'
  | 'paused_for_input'
  | 'takeover'
  | 'recovering'
  | 'completed'
  | 'stopped'
  | 'error'

export type ActionOutcome = 'verified' | 'dispatched' | 'surface_changed' | 'unknown' | 'failed'

export type ErrorCategory =
  | 'permission'
  | 'connection'
  | 'target_not_found'
  | 'target_lost'
  | 'focus_lost'
  | 'ambiguous_element'
  | 'surface_changed'
  | 'model_error'
  | 'security_blocked'
  | 'cancelled'
  | 'unknown'

export interface ClassifiedError {
  category: ErrorCategory
  title: string
  detail: string
  recoverable: boolean
  suggestTakeover: boolean
}

export interface TargetRef {
  id: number
  pid: number
  name: string
  bundle: string
  width: number
  height: number
  icon?: string
}

export interface SkillLaunchPlan {
  mode: 'direct' | 'needs_scope_switch' | 'blocked'
  reason?: string
  requiredApp?: string
  prependSwitch?: Step
  steps: Step[]
}

/**
 * Resolve how a skill should be launched under the current scope & active target.
 * - Global mode: app-specific skills are allowed directly; if current target does not match
 *   and the skill does not already begin with a matching switch, prepend an automatic switch step.
 * - Window mode: matching app or wildcard '*' runs directly; cross-app skill requires an explicit
 *   one-time user confirmation to switch to global mode (never silently expands scope).
 */
export function resolveSkillLaunchPlan(
  skill: Skill,
  steps: Step[],
  opts: { scope: ExecutionScope; target?: TargetRef },
): SkillLaunchPlan {
  if (!skill.approved) {
    return { mode: 'blocked', reason: '该技能尚未审核，请先在技能页审核并启用', steps: [] }
  }
  const activeSteps = steps.filter(Boolean)
  if (!activeSteps.length) {
    return { mode: 'blocked', reason: '该技能没有可执行步骤', steps: [] }
  }
  const bundle = skill.bundle || '*'
  const switches = activeSteps.filter((s) => s.kind === 'switch')
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
  const dedicated = bundle !== '*'
  const matchesTarget = (app: string) =>
    !!opts.target && (same(app, opts.target.bundle) || same(app, opts.target.name))
  if (
    dedicated &&
    switches.some((s) => !same(s.app, bundle) && !(opts.target?.bundle === bundle && matchesTarget(s.app)))
  ) {
    return { mode: 'blocked', reason: '单应用技能包含其他应用的切换步骤，请检查技能范围', steps: [] }
  }
  if (opts.scope === 'window') {
    if (
      !opts.target ||
      (dedicated && opts.target.bundle !== bundle) ||
      switches.some((s) => !matchesTarget(s.app))
    ) {
      return { mode: 'needs_scope_switch', requiredApp: dedicated ? bundle : '多个应用', steps: activeSteps }
    }
    // Already constrained to the approved window. No global switch may reach DSH.
    const local = activeSteps.filter((s) => s.kind !== 'switch')
    return local.length
      ? { mode: 'direct', steps: local }
      : { mode: 'blocked', reason: '已定位到指定窗口', steps: [] }
  }
  if (activeSteps[0].kind === 'switch' || (opts.target && (!dedicated || opts.target.bundle === bundle)))
    return { mode: 'direct', steps: activeSteps }
  if (!dedicated)
    return { mode: 'blocked', reason: '该技能缺少起始应用，请指定窗口或在第一步添加切换应用', steps: [] }
  const prependSwitch: Step = { kind: 'switch', app: bundle }
  return { mode: 'direct', requiredApp: bundle, prependSwitch, steps: [prependSwitch, ...activeSteps] }
}

/**
 * Classify raw Rust/DSH/runtime errors into structured categories with clear Chinese messaging.
 */
export function classifyError(raw: unknown): ClassifiedError {
  const msg = String(raw instanceof Error ? raw.message : raw || '').trim()
  const lower = msg.toLowerCase()
  if (!msg || msg === '已停止' || msg === 'LIVE_INTERRUPTED' || msg.includes('已取消')) {
    return {
      category: 'cancelled',
      title: '已停止',
      detail: msg && msg !== 'LIVE_INTERRUPTED' ? msg : '任务已停止',
      recoverable: true,
      suggestTakeover: false,
    }
  }
  if (msg.includes('安全限制') || msg.includes('拒绝') || msg.includes('未授权')) {
    return {
      category: 'security_blocked',
      title: '操作受限',
      detail: msg,
      recoverable: false,
      suggestTakeover: false,
    }
  }
  if (lower.includes('window_changed') || lower.includes('window_not_found'))
    return {
      category: 'surface_changed',
      title: '界面已变化',
      detail: '界面已变化，请重新观察后继续',
      recoverable: true,
      suggestTakeover: false,
    }
  if (msg.includes('APP_NOT_FOUND'))
    return {
      category: 'target_not_found',
      title: '未找到目标应用',
      detail: '未找到目标应用，请确认应用已安装或已打开',
      recoverable: true,
      suggestTakeover: false,
    }
  if (msg.includes('辅助功能') || msg.includes('录屏') || msg.includes('权限') || msg.includes('运行环境')) {
    return {
      category: 'permission',
      title: '需要系统权限或运行环境',
      detail: msg,
      recoverable: true,
      suggestTakeover: false,
    }
  }
  if (msg.includes('APP_NOT_FOUND') || msg.includes('未找到正在运行') || msg.includes('未找到此窗口')) {
    return {
      category: 'target_not_found',
      title: '未找到目标应用或窗口',
      detail: msg.includes('APP_NOT_FOUND') ? '未找到目标应用，请确认应用已安装或已打开' : msg,
      recoverable: true,
      suggestTakeover: true,
    }
  }
  if (msg.includes('已失焦')) {
    return {
      category: 'focus_lost',
      title: '目标窗口已失焦',
      detail: '目标窗口不再位于前台，你可以切回窗口或手动接管后继续',
      recoverable: true,
      suggestTakeover: true,
    }
  }
  if (msg.includes('已关闭') || msg.includes('已变化') || msg.includes('已断开') || msg.includes('不可见')) {
    return {
      category: 'target_lost',
      title: '目标窗口状态已变化',
      detail: msg,
      recoverable: true,
      suggestTakeover: true,
    }
  }
  if (msg.includes('同名按钮') || msg.includes('唯一')) {
    return {
      category: 'ambiguous_element',
      title: '未找到唯一匹配的界面按钮',
      detail: msg,
      recoverable: true,
      suggestTakeover: true,
    }
  }
  if (msg.includes('界面已更新') || msg.includes('重新观察') || lower.includes('window_changed')) {
    return {
      category: 'surface_changed',
      title: '界面刚刚发生变化',
      detail: '已暂停当前步骤，重新观察界面后即可继续',
      recoverable: true,
      suggestTakeover: false,
    }
  }
  if (msg.includes('连接中断') || msg.includes('超时') || msg.includes('MCP')) {
    return {
      category: 'connection',
      title: '桌面控制连接中断',
      detail: '连接超时或已断开，系统将在下次执行时自动重连',
      recoverable: true,
      suggestTakeover: false,
    }
  }
  if (
    msg.includes('API Key') ||
    msg.includes('模型') ||
    msg.includes('JSON') ||
    msg.includes('DSH 请求失败')
  ) {
    return {
      category: 'model_error',
      title: '模型规划未完成',
      detail: msg,
      recoverable: true,
      suggestTakeover: true,
    }
  }
  return {
    category: 'unknown',
    title: '操作未完成',
    detail: msg,
    recoverable: true,
    suggestTakeover: true,
  }
}

export function formatUserError(raw: unknown): string {
  const c = classifyError(raw)
  return c.detail || c.title
}

/**
 * Combine base task with real-time supplemental instructions.
 * Latest revision always takes highest precedence.
 */
export function mergeTaskWithRevisions(baseTask: string, revisions: string[]): string {
  const clean = revisions.map((r) => r.trim()).filter(Boolean)
  if (!clean.length) return baseTask.trim()
  const lines = clean.map((r, i) => `${i + 1}. ${r}`).join('\n')
  return `${baseTask.trim()}\n\n[实时补充要求（最新要求优先）]\n${lines}`
}

export function formatOutcomeLabel(outcome: ActionOutcome): string {
  switch (outcome) {
    case 'verified':
      return '已确认生效'
    case 'dispatched':
      return '已发送操作'
    case 'surface_changed':
      return '界面已变化'
    case 'unknown':
      return '结果待确认'
    case 'failed':
      return '执行失败'
  }
}
