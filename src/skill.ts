// Semantic skill schema v2, smart demonstration recording cleaner, parameter detection, and multi-demo fusion.
import { checkText, describe, uid as makeId, type Skill, type Step } from './core.ts'

export interface SemanticTarget {
  role?: string
  name?: string
  app?: string
  appName?: string
  bounds?: [number, number, number, number]
  fallbackPoint?: [number, number]
}

export interface SemanticStep {
  id: string
  intent: string
  step: Step
  target?: SemanticTarget
  expected?: string
  verifyButton?: string
  confidence?: 'high' | 'medium' | 'low'
  status?: 'kept' | 'merged' | 'folded' | 'suspect'
  reason?: string
  disabled?: boolean
  rawIndices?: number[]
  manualDescription?: boolean
}

export interface RawRecordedEvent {
  kind: 'click' | 'scroll' | 'switch' | 'up'
  x?: number
  y?: number
  delta?: number
  app?: string
  bundle?: string
  name?: string
  ms?: number
  count?: number
  window?: number
  button?: ButtonCandidate
}

export interface ButtonCandidate {
  name: string
  rect: [number, number, number, number]
}

export interface ParamCandidate {
  stepIndex: number
  text: string
  suggestedName: string
  reason: string
}

export interface CleanedRecording {
  steps: SemanticStep[]
  rawEvents: RawRecordedEvent[]
  rawCount: number
  keptCount: number
  mergedCount: number
  foldedCount: number
  suspectCount: number
  apps: string[]
  paramCandidates: ParamCandidate[]
}

export interface FusionResult {
  skill: Skill
  summary: {
    added: number
    changed: number
    parameterized: string[]
    versionCount: number
  }
}

const KEY_LABELS: Record<string, string> = {
  return: '回车键',
  tab: 'Tab 键',
  escape: 'Esc 键',
  space: '空格键',
  up: '方向上键',
  down: '方向下键',
  left: '方向左键',
  right: '方向右键',
}

const SECRET_TEXT_RE =
  /^(sk-[a-z0-9]{12,}|ghp_[a-z0-9]{12,}|bearer\s+\S+|eyJ[a-zA-Z0-9_-]{12,}|[A-Za-z0-9+/]{32,}={0,2})$/i

export function describeSemanticStep(
  step: Step,
  target?: SemanticTarget,
  appLabel: (bundle: string) => string = (b) => b,
): string {
  switch (step.kind) {
    case 'switch': {
      const label = target?.appName || appLabel(step.app)
      return `切换到「${label}」`
    }
    case 'button':
      return `点击「${step.name}」`
    case 'click':
      if (target?.name) return `点击「${target.name}」`
      return '点击界面位置'
    case 'scroll':
      return step.delta > 0 ? '向上滚动界面' : '向下滚动界面'
    case 'type':
      return `输入「${step.text}」`
    case 'key':
      return `按${KEY_LABELS[step.key] ?? step.key}`
  }
}

export function stepTechnicalSummary(step: Step, target?: SemanticTarget): string {
  const parts: string[] = [describe(step)]
  if (target?.role && target?.name) parts.push(`控件: ${target.role} "${target.name}"`)
  if (target?.fallbackPoint) parts.push(`备选坐标: (${target.fallbackPoint[0]}, ${target.fallbackPoint[1]})`)
  return parts.join(' · ')
}

/**
 * Lazy migration from v1 Skill (versions only) to v2 semantic steps.
 */
export function ensureSemanticSteps(
  skill: Skill,
  versionIndex = skill.versions.length - 1,
  appLabel: (bundle: string) => string = (b) => b,
): SemanticStep[] {
  const rawSteps = skill.versions[versionIndex] ?? []
  const existing = skill.semanticSteps
  if (
    versionIndex === skill.versions.length - 1 &&
    Array.isArray(existing) &&
    existing.length === rawSteps.length
  ) {
    return existing.map((item, i) => ({
      ...item,
      id: item.id || `step-${i + 1}`,
      step: rawSteps[i],
      intent: item.intent?.trim() || describeSemanticStep(rawSteps[i], item.target, appLabel),
    }))
  }
  return rawSteps.map((step, i) => ({
    id: `step-${i + 1}`,
    intent: describeSemanticStep(step, undefined, appLabel),
    step,
    confidence: step.kind === 'button' || step.kind === 'switch' || step.kind === 'key' ? 'high' : 'medium',
    status: 'kept',
  }))
}

/**
 * Extract active executable steps from semantic steps (excluding disabled or folded steps).
 */
export function activeStepsFromSemantic(items: SemanticStep[]): Step[] {
  return items
    .filter((s) => !s.disabled && s.status !== 'folded' && s.target?.role !== 'drag')
    .map((s) => s.step)
}

/**
 * Collect unique app bundles/names referenced by a skill.
 */
export function skillApplications(skill: Skill, steps?: Step[]): string[] {
  const set = new Set<string>()
  if (skill.bundle && skill.bundle !== '*') set.add(skill.bundle)
  const list = steps ?? skill.versions[skill.versions.length - 1] ?? []
  for (const s of list) {
    if (s.kind === 'switch' && s.app.trim()) set.add(s.app.trim())
  }
  return [...set]
}

function findMatchingButton(x: number, y: number, buttons: ButtonCandidate[]): ButtonCandidate | undefined {
  const hits = buttons.filter(
    ({ rect: [left, top, width, height] }) =>
      width > 0 &&
      height > 0 &&
      x >= Math.floor(left) &&
      x < left + width &&
      y >= Math.floor(top) &&
      y < top + height,
  )
  if (hits.length !== 1 || buttons.filter((b) => b.name === hits[0].name).length !== 1) return
  const name = hits[0].name.trim()
  if (!name || name.length > 80 || SECRET_TEXT_RE.test(name)) return
  try {
    return { ...hits[0], name: checkText(name, 80) }
  } catch {
    return
  }
}

/**
 * Deterministic smart demonstration cleaner:
 * - Preserves raw events for inspection & recovery.
 * - Detects drags (never converts drag into a normal click) & double clicks.
 * - Merges consecutive scrolls at nearby coordinates in the same direction.
 * - Deduplicates rapid redundant switch events.
 * - Flags rapid duplicate clicks / bounce clicks as folded/suspect (recoverable, never silently deleting focus clicks).
 * - Matches clicks to accessibility button candidates when available.
 */
export function cleanRecording(
  rawEvents: RawRecordedEvent[],
  buttons: ButtonCandidate[] = [],
  appLabel: (bundle: string) => string = (b) => b,
): CleanedRecording {
  const steps: SemanticStep[] = []
  const apps = new Set<string>()
  let mergedCount = 0
  let foldedCount = 0
  let suspectCount = 0

  let i = 0
  while (i < rawEvents.length) {
    const ev = rawEvents[i]
    if (!ev || ev.kind === 'up') {
      i++
      continue
    }

    if (ev.kind === 'switch') {
      const app = (ev.bundle || ev.app || '').trim()
      if (!app) {
        i++
        continue
      }
      apps.add(app)
      // Deduplicate consecutive switches to the same app
      const prev = steps[steps.length - 1]
      if (prev && prev.step.kind === 'switch' && prev.step.app.toLowerCase() === app.toLowerCase()) {
        prev.rawIndices = [...(prev.rawIndices ?? []), i]
        mergedCount++
        i++
        continue
      }
      const step: Step = { kind: 'switch', app }
      const target: SemanticTarget = { app, appName: ev.name || appLabel(app) }
      steps.push({
        id: makeId(),
        intent: describeSemanticStep(step, target, appLabel),
        step,
        target,
        confidence: 'high',
        status: 'kept',
        rawIndices: [i],
      })
      i++
      continue
    }

    if (ev.kind === 'scroll') {
      const x = Math.max(0, Math.min(999, Math.round(ev.x ?? 500)))
      const y = Math.max(0, Math.min(999, Math.round(ev.y ?? 500)))
      let delta = ev.delta ?? -1
      const indices = [i]
      let j = i + 1
      while (j < rawEvents.length) {
        const next = rawEvents[j]
        if (next.kind !== 'scroll') break
        const nx = next.x ?? x
        const ny = next.y ?? y
        const nd = next.delta ?? 0
        if (Math.sign(nd) !== Math.sign(delta) || Math.hypot(nx - x, ny - y) > 100) break
        const combined = delta + nd
        if (Math.abs(combined) > 10) break
        delta = combined
        indices.push(j)
        mergedCount++
        j++
      }
      const clamped = Math.max(-10, Math.min(10, Math.round(delta))) || (delta > 0 ? 1 : -1)
      const step: Step = { kind: 'scroll', x, y, delta: clamped }
      steps.push({
        id: makeId(),
        intent: describeSemanticStep(step, undefined, appLabel),
        step,
        confidence: 'medium',
        status: indices.length > 1 ? 'merged' : 'kept',
        reason: indices.length > 1 ? `已合并 ${indices.length} 次连续滚动` : undefined,
        rawIndices: indices,
      })
      i = j
      continue
    }

    if (ev.kind === 'click') {
      const x = Math.max(0, Math.min(999, Math.round(ev.x ?? 0)))
      const y = Math.max(0, Math.min(999, Math.round(ev.y ?? 0)))
      const indices = [i]
      const evidence = ev.button ? [ev.button] : buttons
      // Look ahead for paired mouse-up to detect drag
      const next = rawEvents[i + 1]
      const paired = next?.kind === 'up' && typeof next.x === 'number' && typeof next.y === 'number'
      if (paired) indices.push(i + 1)
      i += indices.length
      const drag =
        paired &&
        (Math.hypot(next.x! - x, next.y! - y) >= 8 ||
          (ev.window !== undefined && next.window !== undefined && ev.window !== next.window))
      // Legacy recordings contain complete clicks. Native pointer-down events require a matching release.
      if (drag || (!paired && ev.window !== undefined)) {
        suspectCount++
        steps.push({
          id: makeId(),
          intent: drag ? '拖动（不可自动回放）' : '未完成的按压',
          step: { kind: 'click', x, y },
          target: { role: 'drag', fallbackPoint: [x, y] },
          confidence: 'low',
          status: 'suspect',
          disabled: true,
          reason: '无法确认点击，请检查步骤',
          rawIndices: indices,
        })
        continue
      }

      // Check for rapid double-click (two clicks within 450ms and 18 thousandths)
      const prev = steps[steps.length - 1]
      const prevRawIdx = prev?.rawIndices?.[0]
      const prevRaw = typeof prevRawIdx === 'number' ? rawEvents[prevRawIdx] : undefined
      if (
        prev &&
        prev.step.kind === 'click' &&
        prev.status !== 'folded' &&
        !prev.disabled &&
        prevRaw?.kind === 'click' &&
        prevRaw.window === ev.window &&
        prevRaw.bundle === ev.bundle &&
        typeof ev.ms === 'number' &&
        typeof prevRaw.ms === 'number' &&
        ev.ms - prevRaw.ms >= 0 &&
        ev.ms - prevRaw.ms <= 450 &&
        Math.hypot(prev.step.x - x, prev.step.y - y) <= 18
      ) {
        // Could be a double click or accidental double tap — keep as folded/recoverable or note it
        const isRapidAccidental = ev.count !== 2 && ev.ms - prevRaw.ms < 120
        const btn = findMatchingButton(x, y, evidence)
        const step: Step = { kind: 'click', x, y }
        const target: SemanticTarget | undefined = btn
          ? { role: 'button', name: btn.name, bounds: btn.rect, fallbackPoint: [x, y] }
          : { fallbackPoint: [x, y] }
        if (isRapidAccidental) {
          foldedCount++
          steps.push({
            id: makeId(),
            intent: describeSemanticStep(step, target, appLabel),
            step,
            target,
            confidence: 'low',
            status: 'folded',
            disabled: true,
            reason: '疑似极短间隔重复点击，已自动折叠（可恢复）',
            rawIndices: indices,
          })
          continue
        }
        // Preserve second click for genuine double-click, annotate clearly
        steps.push({
          id: makeId(),
          intent: btn ? `双击「${btn.name}」` : '双击同一位置',
          step,
          target,
          confidence: btn ? 'high' : 'medium',
          status: 'kept',
          reason: '检测到双击的第二下点击',
          rawIndices: indices,
        })
        continue
      }

      const btn = findMatchingButton(x, y, evidence)
      const step: Step = { kind: 'click', x, y }
      const target: SemanticTarget = btn
        ? { role: 'button', name: btn.name, bounds: btn.rect, fallbackPoint: [x, y] }
        : { fallbackPoint: [x, y] }
      steps.push({
        id: makeId(),
        intent: describeSemanticStep(step, target, appLabel),
        step,
        target,
        confidence: btn ? 'high' : 'medium',
        status: 'kept',
        rawIndices: indices,
      })
      continue
    }

    i++
  }

  // Detect obvious app-switch bounce (switch A -> switch B without any action in between)
  for (let idx = 0; idx < steps.length - 1; idx++) {
    const cur = steps[idx]
    const nxt = steps[idx + 1]
    if (
      cur.step.kind === 'switch' &&
      nxt.step.kind === 'switch' &&
      cur.status === 'kept' &&
      cur.step.app.toLowerCase() !== nxt.step.app.toLowerCase()
    ) {
      cur.status = 'folded'
      cur.disabled = true
      cur.reason = '切换后未执行任何操作，已折叠（可恢复）'
      foldedCount++
    }
  }

  const keptCount = steps.filter((s) => !s.disabled && s.status !== 'folded').length
  const paramCandidates = detectParamCandidates(steps.map((s) => s.step))

  return {
    steps,
    rawEvents,
    rawCount: rawEvents.filter((e) => e.kind !== 'up').length,
    keptCount,
    mergedCount,
    foldedCount,
    suspectCount,
    apps: [...apps],
    paramCandidates,
  }
}

/**
 * Identify likely parameterizable text inputs while excluding secrets/tokens/already-templated values.
 */
export function detectParamCandidates(steps: Step[]): ParamCandidate[] {
  const out: ParamCandidate[] = []
  let idx = 1
  steps.forEach((step, stepIndex) => {
    if (step.kind !== 'type') return
    const text = step.text.trim()
    if (!text || /\{\{[^}]+\}\}/.test(text)) return
    if (SECRET_TEXT_RE.test(text)) return
    let suggestedName = `参数${idx}`
    let reason = '可替换为运行参数，方便复用'
    if (/^https?:\/\//i.test(text)) {
      suggestedName = '网址'
      reason = '检测到网址输入'
    } else if (/\.[a-z0-9]{2,5}$/i.test(text) && !text.includes(' ')) {
      suggestedName = '文件名'
      reason = '检测到文件名'
    } else if (text.length >= 2 && text.length <= 40) {
      suggestedName = idx === 1 ? '关键词' : `内容${idx}`
      reason = '检测到文本输入，可参数化'
    }
    out.push({ stepIndex, text, suggestedName, reason })
    idx++
  })
  return out
}

/**
 * Fuse a new demonstration into an existing skill:
 * - Preserves full version history in `versions`.
 * - Detects differing `type` texts at aligned indices and suggests/applies `{{参数}}` templates.
 * - Requires re-approval (`approved: false`) whenever executable steps change.
 */
export function fuseDemoIntoSkill(
  existing: Skill,
  newSteps: Step[],
  newSemantic?: SemanticStep[],
  appLabel: (bundle: string) => string = (b) => b,
): FusionResult {
  const prevSteps = existing.versions[existing.versions.length - 1] ?? []
  const fused: Step[] = []
  const parameterized: string[] = []
  let added = 0
  let changed = 0

  const oldApps = skillApplications(existing, prevSteps).sort()
  const newApps = skillApplications(existing, newSteps).sort()
  if (JSON.stringify(oldApps) !== JSON.stringify(newApps))
    throw Error('示范涉及的应用与原技能不同，请另存为新技能')
  const aligned =
    prevSteps.length === newSteps.length &&
    prevSteps.every((step, index) => {
      const next = newSteps[index]
      if (step.kind !== next.kind) return false
      return step.kind === 'type' || JSON.stringify(step) === JSON.stringify(next)
    })
  const maxLen = Math.max(prevSteps.length, newSteps.length)
  for (let i = 0; i < maxLen; i++) {
    const a = prevSteps[i]
    const b = newSteps[i]
    if (!a && b) {
      fused.push(b)
      added++
      continue
    }
    if (a && !b) {
      // Keep new demo's shorter path if it cleanly replaces trailing steps
      changed++
      continue
    }
    if (a && b) {
      if (
        aligned &&
        a.kind === 'type' &&
        b.kind === 'type' &&
        a.text !== b.text &&
        !SECRET_TEXT_RE.test(a.text) &&
        !SECRET_TEXT_RE.test(b.text)
      ) {
        if (/\{\{[^}]+\}\}/.test(a.text)) {
          fused.push(a)
        } else {
          const name = parameterized.length === 0 ? '输入内容' : `输入内容${parameterized.length + 1}`
          parameterized.push(name)
          fused.push({ kind: 'type', text: `{{${name}}}` })
          changed++
        }
      } else if (JSON.stringify(a) !== JSON.stringify(b)) {
        fused.push(b)
        changed++
      } else {
        fused.push(a)
      }
    }
  }

  const finalSteps = fused.length ? fused : newSteps
  const semanticSteps: SemanticStep[] = finalSteps.map((step, idx) => {
    const match =
      newSemantic?.[idx] ??
      (JSON.stringify(prevSteps[idx]) === JSON.stringify(step) ? existing.semanticSteps?.[idx] : undefined)
    return {
      id: match?.id || `step-${idx + 1}`,
      intent:
        match?.manualDescription && match.intent
          ? match.intent
          : describeSemanticStep(step, match?.target, appLabel),
      step,
      target: match?.target,
      expected: match?.expected,
      verifyButton: match?.verifyButton,
      confidence: match?.confidence ?? (step.kind === 'button' || step.kind === 'switch' ? 'high' : 'medium'),
      status: 'kept',
    }
  })

  const versions = [...existing.versions, finalSteps].slice(-30)
  const apps = skillApplications({ ...existing, versions }, finalSteps)
  const updated: Skill = {
    ...existing,
    schemaVersion: 2,
    approved: false,
    versions,
    semanticSteps,
    applications: apps,
  }
  return {
    skill: updated,
    summary: {
      added,
      changed,
      parameterized,
      versionCount: versions.length,
    },
  }
}

/**
 * Sanitize optional semanticSteps loaded from JSON/YAML so untrusted files cannot inject
 * control chars, huge payloads, or mismatched step counts.
 */
export function sanitizeSemanticSteps(
  raw: unknown,
  steps: Step[],
  appLabel: (bundle: string) => string = (b) => b,
): SemanticStep[] | undefined {
  if (!Array.isArray(raw) || raw.length !== steps.length) return undefined
  return steps.map((step, i) => {
    const item = (raw[i] && typeof raw[i] === 'object' ? raw[i] : {}) as Record<string, unknown>
    let intent = describeSemanticStep(step, undefined, appLabel)
    if (typeof item.intent === 'string' && item.intent.trim()) {
      try {
        intent = checkText(item.intent, 120)
      } catch {
        // fall back to deterministic description
      }
    }
    let expected: string | undefined
    if (typeof item.expected === 'string' && item.expected.trim()) {
      try {
        expected = checkText(item.expected, 120)
      } catch {
        expected = undefined
      }
    }
    let target: SemanticTarget | undefined
    if (item.target && typeof item.target === 'object') {
      const t = item.target as Record<string, unknown>
      const cleanTarget: SemanticTarget = {}
      if (typeof t.role === 'string' && ['button', 'drag', 'link'].includes(t.role)) cleanTarget.role = t.role
      if (typeof t.name === 'string' && t.name.trim()) {
        try {
          cleanTarget.name = checkText(t.name, 80)
        } catch {
          // ignore
        }
      }
      if (step.kind === 'switch') cleanTarget.app = step.app
      if (
        Array.isArray(t.bounds) &&
        t.bounds.length === 4 &&
        t.bounds.every((n) => Number.isFinite(n) && n >= 0 && n <= 1000)
      )
        cleanTarget.bounds = t.bounds as [number, number, number, number]
      if (
        Array.isArray(t.fallbackPoint) &&
        t.fallbackPoint.length === 2 &&
        Number.isFinite(t.fallbackPoint[0]) &&
        Number.isFinite(t.fallbackPoint[1])
      ) {
        cleanTarget.fallbackPoint = [
          Math.max(0, Math.min(999, Math.round(t.fallbackPoint[0]))),
          Math.max(0, Math.min(999, Math.round(t.fallbackPoint[1]))),
        ]
      }
      if (Object.keys(cleanTarget).length) target = cleanTarget
    }
    const confidence =
      item.confidence === 'high' || item.confidence === 'medium' || item.confidence === 'low'
        ? item.confidence
        : undefined
    return {
      id: `step-${i + 1}`,
      intent,
      step,
      ...(target ? { target } : {}),
      ...(expected ? { expected } : {}),
      ...(typeof item.verifyButton === 'string' && item.verifyButton.trim()
        ? { verifyButton: checkText(item.verifyButton, 80) }
        : {}),
      ...(confidence ? { confidence } : {}),
      status: 'kept',
      ...(item.manualDescription === true ? { manualDescription: true } : {}),
    }
  })
}
