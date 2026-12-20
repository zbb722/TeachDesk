import {
  checkText,
  decision,
  uid,
  validate,
  type Project,
  type Step,
  type Target,
  type Skill,
} from './core.ts'
import { parseProgress, type TaskProgress } from './task.ts'

export type Lesson = {
  kind: 'correction' | 'optimization' | 'preference'
  when: string
  how: string
  result: string
}

export type Experience = Lesson & {
  id: string
  app: string
  bundle: string
  steps: Step[]
  wins: number
  misses: number
  drafted?: boolean
}

export type PointerSample = {
  kind: 'click' | 'up' | 'scroll'
  x: number
  y: number
  ms?: number
  delta?: number
}
type Gesture =
  | Step
  | { kind: 'doubleClick'; x: number; y: number }
  | { kind: 'drag'; x: number; y: number; toX: number; toY: number }

// Gestures are evidence for planning, never additional executable action types.
export function gestures(samples: PointerSample[]): Gesture[] {
  const events: Gesture[] = []
  let lastDown = -Infinity
  for (const sample of samples.slice(0, 40)) {
    const { kind, x, y, ms } = sample
    const prev = events.at(-1)
    if (kind === 'scroll') {
      events.push(validate([{ kind, x, y, delta: sample.delta }])[0])
      continue
    }
    const point = validate([{ kind: 'click', x, y }])[0]
    if (kind === 'up') {
      if (prev?.kind === 'click' && Math.hypot(prev.x - x, prev.y - y) > 5)
        events[events.length - 1] = { kind: 'drag', x: prev.x, y: prev.y, toX: x, toY: y }
      continue
    }
    if (kind !== 'click') throw Error('无法识别纠正操作')
    if (
      prev?.kind === 'click' &&
      ms !== undefined &&
      ms >= lastDown &&
      ms - lastDown < 450 &&
      Math.hypot(prev.x - x, prev.y - y) <= 5
    )
      events[events.length - 1] = { kind: 'doubleClick', x, y }
    else events.push(point)
    lastDown = ms ?? -Infinity
  }
  return events.slice(0, 20)
}

export type Correction = {
  events: Gesture[]
  interrupted?: string
  note?: string
  learn: boolean
}

export function feedback() {
  return { candidates: [] as Experience[], used: new Set<string>(), corrected: new Set<string>() }
}
export type Feedback = ReturnType<typeof feedback>

// Keep optional learning and progress metadata out of the executable decision schema.
export function readPlan(raw: unknown): {
  response: ReturnType<typeof decision>
  lesson: unknown
  usedExperience: unknown
  progress?: TaskProgress
} {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('无法识别模型返回')
  const { lesson, usedExperience, progress, ...plan } = raw as Record<string, unknown>
  return { response: decision(plan), lesson, usedExperience, progress: parseProgress(progress) }
}

export function makeExperience(raw: unknown, target: Target, events: Gesture[]): Experience | undefined {
  if (!raw || typeof raw !== 'object' || !events.length || events.length >= 20) return
  const value = raw as Lesson
  if (!['correction', 'optimization', 'preference'].includes(value.kind)) return
  try {
    const when = checkText(value.when, 60)
    const how = checkText(value.how, 140)
    const result = checkText(value.result, 80)
    const text = [when, how, result].join(' ')
    if (
      /密码|验证码|账号|令牌|密钥|私钥|登录|付款|转账|删除|password|token|login|secret|api.?key|https?:|@|[\\/]|\d{7}|[a-z0-9_-]{24,}|\d+\s*[,，]\s*\d+/i.test(
        text,
      )
    )
      return
    const steps = events.some((e) => e.kind === 'drag')
      ? []
      : validate(
          events.flatMap<Step>((e) =>
            e.kind === 'doubleClick' ? Array(2).fill({ kind: 'click', x: e.x, y: e.y }) : [e],
          ),
        )
    if (steps.some((s) => s.kind !== 'click' && s.kind !== 'scroll')) return
    return {
      id: uid(),
      app: target.name,
      bundle: target.bundle,
      when,
      how,
      result,
      kind: value.kind,
      steps,
      wins: 0,
      misses: 0,
    }
  } catch {
    return
  }
}

function words(text: string) {
  const parts = text.toLowerCase().match(/[a-z0-9]{2,}|[\u4e00-\u9fff]{2,}/g) ?? []
  return new Set(
    parts.flatMap((s) =>
      /^[a-z0-9]/.test(s) ? [s] : Array.from({ length: s.length - 1 }, (_, i) => s.slice(i, i + 2)),
    ),
  )
}

export function recall(p: Project, t: Target | undefined, task: string, feedback: Feedback) {
  if (!p.learning || !t) return []
  const terms = words(task)
  return (p.experiences ?? [])
    .filter((e) => e.bundle === t.bundle && e.misses < 2 && !feedback.corrected.has(e.id))
    .map((e) => {
      const shared = [...words(e.when + ' ' + e.how)].filter((w) => terms.has(w)).length
      return { e, score: (shared * (1 + Math.min(3, e.wins) / 4)) / (1 + e.misses) }
    })
    .filter((row) => row.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map(({ e: { id, when, how, result } }) => ({ id, when, how, result }))
}

export function draftFrom(e: Experience): Skill {
  return {
    id: uid(),
    name: e.when,
    bundle: e.bundle,
    approved: false,
    versions: [validate(e.steps)],
    note: e.how + ' · ' + e.result,
    experienceId: e.id,
  }
}

// Count at most one use per task. Neither a suggestion nor a takeover alone is a success.
export function settle(p: Project, f: Feedback, done: boolean): Partial<Project> {
  if (!p.learning || !(f.candidates.length || f.used.size || f.corrected.size)) return {}
  const skills = [...p.skills]
  const rows = (p.experiences ?? []).map((e) => {
    if (f.corrected.has(e.id)) return { ...e, misses: e.misses + 1 }
    if (!done || !f.used.has(e.id)) return e
    const next = { ...e, wins: e.wins + 1, misses: Math.max(0, e.misses - 1) }
    if (
      next.steps.length &&
      next.wins >= 3 &&
      !e.drafted &&
      skills.length < 100 &&
      !skills.some((s) => s.experienceId === e.id)
    ) {
      skills.unshift(draftFrom(e))
      next.drafted = true
    }
    return next
  })
  if (done)
    for (const candidate of f.candidates) {
      const idx = rows.findIndex((e) => e.bundle === candidate.bundle && e.when === candidate.when)
      if (idx >= 0) {
        const old = rows.splice(idx, 1)[0]
        rows.unshift(old.how === candidate.how ? { ...old, steps: candidate.steps, misses: 0 } : candidate)
      } else rows.unshift(candidate)
    }
  return { experiences: rows.slice(0, 80), skills }
}
