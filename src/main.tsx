import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  ArrowUp,
  ChevronDown,
  Check,
  RefreshCw,
  CircleDot,
  CheckCircle2,
  CircleStop,
  Keyboard,
  Download,
  FileInput,
  History,
  Layers,
  MousePointer2,
  Folder,
  Plus,
  Settings,
  X,
  ShieldCheck,
  Play,
  Pause,
  ArrowUpRight,
  PanelLeft,
  Trash2,
  Zap,
  Eye,
  FileText,
  Sun,
  Moon,
  Monitor,
  Globe,
  Loader2,
  Maximize2,
  Minimize2,
  MessageSquare,
  AlertCircle,
  MessageSquarePlus,
  RotateCcw,
} from 'lucide-react'
import {
  uid,
  bind,
  params,
  project,
  describe,
  context,
  localTask,
  checkText,
  validate,
  point,
  stepDelayMs,
  planLimit,
  repeatingClick,
  noteDispatch,
  type PlanNote,
  MAX_SKILL_STEPS,
  selectReasoningEffort,
  type ButtonHint,
  type Target,
  type Frame,
  type Project,
  type Workspace,
  type Skill,
  type Step,
  type Thread,
  type Turn,
} from './core'
import { Studio, StepFields, newSkill } from './Studio'
import * as api from './bridge'
import {
  feedback,
  gestures,
  type PointerSample,
  makeExperience,
  readPlan,
  recall,
  settle,
  type Correction,
  type Feedback,
} from './experience.ts'
import { Experiences } from './Experiences'
import {
  cleanRecording,
  describeSemanticStep,
  fuseDemoIntoSkill,
  type CleanedRecording,
  type RawRecordedEvent,
  type SemanticStep,
} from './skill.ts'
import { formatUserError, resolveSkillLaunchPlan } from './runtime.ts'
import {
  MAX_RECENT_STEPS,
  activeStageLabel,
  buildResumeContext,
  classifyInterruption,
  fitPayloadBudget,
  hasContradictoryDone,
  mergeProgress,
  resumeSummaryText,
  sanitizeProgressText,
  skillVersion,
  type TaskProgress,
  type TaskResumeBody,
  type TaskResumeRecord,
  type TaskResumeStatus,
} from './task.ts'
import { startPerf } from './perf'
import './style.css'

type Permissions = { accessibility: boolean; screenRecording: boolean }
type ThemeMode = 'system' | 'light' | 'dark'
type ReadyCheck = { ready?: boolean; surfaceChanged?: boolean; foreground?: boolean }
type DispatchResult = {
  dispatched?: boolean | null
  surfaceChanged?: boolean
  outcomeUnknown?: boolean
  target?: Target | null
  _taskRevision?: number
  _actionCount?: number
}
type SurfaceChange = 'not_dispatched' | 'unknown' | 'batch_interrupted'
type Job = {
  plannedView?: string
  checks?: (string | undefined)[]
  skillId?: string
  title: string
  steps: Step[]
  history: Step[]
  reason: string
  checkpoint?: string
  ai: boolean
  paused: boolean
}
type LiveSignal = { ticket: number; pressed: boolean; keyboard: boolean }
type LiveRun = {
  scope?: 'window' | 'global'
  pending?: TaskResumeBody['pending']
  previousKinds?: string[]
  skillVersion?: string
  reference?: Skill
  redacted?: boolean
  checkpoint?: string
  completionRetry?: boolean
  ticket: number
  attempts: PlanNote[]
  waits?: number
  surfaceRetries?: number
  input?: 'pausing' | 'editing' | 'resuming'
  inFlight?: Promise<DispatchResult>
  uncertain?: boolean
  continuous: boolean
  feedback: Feedback
  using?: string
  interrupted?: string
  release?: () => void
  keyboard?: boolean
  correction?: Correction
  lastDemo?: { bundle: string; afterStep: number; events: Correction['events'] }
  runId?: string
  turnId?: string
  revision?: number
  actionCount?: number
  progress?: TaskProgress
  verifyOnly?: boolean
  firstActionRequiresConfirm?: boolean
  resumed?: boolean
  skillId?: string
  lastFailure?: string
}
type ScopePrompt = { skill: Skill; steps: Step[]; requiredApp: string }
type Status = Awaited<ReturnType<typeof api.load>>
const isMacNative = api.native && !api.windowsHost

function readTheme(): ThemeMode {
  const saved = localStorage.getItem('teachdesk.theme')
  return saved === 'light' || saved === 'dark' || saved === 'system' ? saved : 'system'
}

function applyTheme(mode: ThemeMode) {
  const dark =
    mode === 'dark' || (mode === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
}
const msg = (e: unknown) => formatUserError(e)
const fatalSessionError = (text: string) => /超时|连接中断|MCP 请求失败|重新连接|目标窗口已关闭/.test(text)

// Isolated 1-second timer component so ticking elapsed seconds in mini-HUD
// never re-renders the entire App component tree.
function MiniTimer({ active, resetKey }: { active: boolean; resetKey: string }) {
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    setElapsed(0)
    if (!active) return
    const id = window.setInterval(() => setElapsed((n) => n + 1), 1000)
    return () => clearInterval(id)
  }, [active, resetKey])
  if (!active) return null
  return <span className="mini-timer">{elapsed}s</span>
}

function ModelSettings({
  ready,
  update,
  notify,
}: {
  ready: boolean
  update: (v: boolean) => void
  notify: (v: string) => void
}) {
  const [value, set] = useState('')
  async function apply(input: string) {
    try {
      const enabled = await api.setKey(input)
      update(enabled)
      set('')
      notify(enabled ? '密钥已保存到本地' : '已清除密钥')
    } catch (e) {
      notify(msg(e))
    }
  }
  return (
    <section className="box stack">
      <div className="row">
        <h3>DeepSeek Flash</h3>
        {ready && <span className="state">已保存</span>}
      </div>
      <div className="row">
        <input
          aria-label="API Key"
          type="password"
          disabled={!api.native}
          autoComplete="off"
          spellCheck={false}
          value={value}
          placeholder={api.native ? 'DeepSeek API Key（本地保存，重启无需重填）' : '仅限桌面端'}
          onChange={(e) => set(e.target.value)}
        />
        {ready && <button onClick={() => apply('')}>清除</button>}
        <button className="primary" disabled={!api.native || !value.trim()} onClick={() => apply(value)}>
          保存
        </button>
      </div>
    </section>
  )
}

function App({ status }: { status: Status }) {
  const [ws, setWs] = useState<Workspace>(status.data)
  const [saved, setSaved] = useState('本地已保存')
  const [page, setPage] = useState(0)
  const [drawer, setDrawer] = useState(false)
  const [winPop, setWinPop] = useState(false)
  const [plusPop, setPlusPop] = useState(false)
  const [menu, setMenu] = useState(false)
  const [scopePrompt, setScopePrompt] = useState<ScopePrompt>()
  const [showPreview, setShowPreviewState] = useState(false)
  const showPreviewRef = useRef(false)
  const setShowPreview = (next: boolean | ((v: boolean) => boolean)) => {
    setShowPreviewState((prev) => {
      const val = typeof next === 'function' ? next(prev) : next
      showPreviewRef.current = val
      return val
    })
  }
  const [showContext, setShowContext] = useState(false)
  const [name, setName] = useState('')
  const [task, setTask] = useState('')
  const [cloud, setCloud] = useState(true)
  const [autoRun, setAutoRunState] = useState(() => localStorage.getItem('teachdesk.autorun') === '1')
  const setAutoRun = (next: boolean | ((v: boolean) => boolean)) => {
    setAutoRunState((prev) => {
      const val = typeof next === 'function' ? next(prev) : next
      localStorage.setItem('teachdesk.autorun', val ? '1' : '0')
      return val
    })
  }
  const [globalMode, setGlobalMode] = useState(true)
  const [job, setJob] = useState<Job>()
  const [busy, setBusy] = useState(false)
  const [draft, setDraft] = useState<Skill>()
  const [demo, setDemo] = useState<Step[]>([])
  const [cleanedDemo, setCleanedDemo] = useState<CleanedRecording>()
  const [showRawDemo, setShowRawDemo] = useState(false)
  const [fuseTarget, setFuseTarget] = useState<Skill>()
  const [hints, setHints] = useState<Record<number, { name: string; use: boolean }>>({})
  const snapshot = useRef<{ after: number; buttons: ButtonHint[]; time?: number; rows?: RawRecordedEvent[] }>(
    { after: 0, buttons: [] },
  )
  const demoItems = cleanedDemo?.steps.filter((s) => !s.disabled && s.status !== 'folded') ?? []
  const [target, setTargetState] = useState<Target>()
  const targetRef = useRef<Target | undefined>(undefined)
  const setTarget = (next?: Target) => {
    targetRef.current = next
    setTargetState(next)
  }
  const [choices, setChoices] = useState<Target[]>([])
  const [connected, setConnected] = useState(false)
  const [frame, setFrame] = useState<Frame>()
  const [waiting, setWaiting] = useState('')
  const [recording, setRecording] = useState(false)
  const [adding, setAdding] = useState(false)
  const [stroke, setStroke] = useState<Step>({ kind: 'click', x: 500, y: 500 })
  const [note, annotate] = useState('')
  const [paramSkill, setParamSkill] = useState<Skill>()
  const [paramValues, setParamValues] = useState<Record<string, string>>({})
  const [skillRef, chooseSkill] = useState('')
  const [consent, setConsentState] = useState(() => localStorage.getItem('teachdesk.consent') !== '0')
  const setConsent = (v: boolean) => {
    setConsentState(v)
    localStorage.setItem('teachdesk.consent', v ? '1' : '0')
  }
  const [theme, setThemeState] = useState<ThemeMode>(readTheme)
  const setTheme = (next: ThemeMode) => {
    setThemeState(next)
    localStorage.setItem('teachdesk.theme', next)
  }
  useEffect(() => {
    applyTheme(theme)
    if (theme !== 'system') return
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onChange = () => applyTheme('system')
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [theme])
  const [keyReady, setKeyReady] = useState(status.key)
  const [perms, setPerms] = useState<Permissions>()
  const [message, setMessage] = useState('')
  const [withContext, include] = useState(false)
  const [done, setDone] = useState('')
  const [pendingLearning, setPendingLearning] = useState<{ turnId: string; feedback: Feedback }>()
  const [resumableTask, setResumableTask] = useState<TaskResumeRecord | null>(null)
  const resumingRef = useRef(false)
  const connectingRun = useRef<string | undefined>(undefined)
  const wsRef = useRef(ws)
  wsRef.current = ws
  const [activeRun, setActiveRun] = useState(false)
  const [miniDismissed, setMiniDismissed] = useState(false)
  const [hudQuick, setHudQuick] = useState(false)
  const [hudLines, setHudLines] = useState(1)
  const [supplementOpen, setSupplementOpen] = useState(false)
  const [supplementText, setSupplementText] = useState('')
  const revisionsRef = useRef<string[]>([])
  const [revisionCount, setRevisionCount] = useState(0)
  const [takeoverNote, setTakeoverNote] = useState('')
  const takeoverNoteRef = useRef('')
  const hudInputRef = useRef<HTMLTextAreaElement>(null)
  const supplementInputRef = useRef<HTMLTextAreaElement>(null)

  const [threadId, setThreadId] = useState<string>()
  const threadIdRef = useRef<string | undefined>(undefined)
  const selectThread = (id?: string) => {
    threadIdRef.current = id
    setThreadId(id)
  }
  const runMeta = useRef<{ task: string; steps: Step[]; active: boolean; failures: number }>({
    task: '',
    steps: [],
    active: false,
    failures: 0,
  })
  const live = useRef<LiveRun | undefined>(undefined)
  const [liveKey, setLiveKey] = useState(() => localStorage.getItem('teachdesk.liveKey') || 'F8')
  const [teaching, setTeaching] = useState<'waiting' | 'held' | 'latched'>()
  const [armed, setArmed] = useState<'key' | 'button'>()
  const [experienceTab, setExperienceTab] = useState(false)
  const chatEnd = useRef<HTMLDivElement>(null)
  const seq = useRef(0)
  const timeout = useRef<number>(0)
  const winWrap = useRef<HTMLDivElement>(null)
  const plusWrap = useRef<HTMLDivElement>(null)
  const projectInput = useRef<HTMLInputElement>(null)

  const p = ws.projects.find((s) => s.id === ws.current)!
  const threads = p.threads ?? []
  const activeThread = threads.find((t) => t.id === threadId)
  const globalSpace = ws.projects.find((s) => s.standalone) || ws.projects[0]
  const userProjects = ws.projects.filter((s) => !s.standalone)
  const inProject = !p.standalone
  const allowed = !!target && p.allowed === target.bundle
  const canRecord = globalMode || allowed
  // Global mode exposes all approved skills (both '*' and app-specific).
  const availableSkills = p.skills.filter(
    (s) => s.approved && (globalMode || s.bundle === '*' || s.bundle === target?.bundle),
  )
  const selectedSkill = availableSkills.find((s) => s.id === skillRef)
  const locked = !!job || busy || recording || supplementOpen
  const frozen = locked || !!draft || !!demo.length
  const canMini = !!job || recording || (activeRun && busy) || supplementOpen
  const shouldCompact = !scopePrompt && !paramSkill && api.native && !miniDismissed && (canMini || hudQuick)
  const hudHeight =
    hudQuick && !canMini
      ? 110 + (message || done ? 30 : 0) + 20 * (hudLines - 1)
      : supplementOpen || teaching === 'latched'
        ? 222
        : 162

  useEffect(() => {
    const el = supplementOpen ? supplementInputRef.current : hudInputRef.current
    if (!el) return
    el.style.height = 'auto'
    const lines = Math.max(1, Math.min(3, Math.ceil((el.scrollHeight - 12) / 20)))
    el.style.height = lines * 20 + 14 + 'px'
    setHudLines(lines)
  }, [supplementOpen, supplementText, task, shouldCompact, canMini])

  useEffect(() => {
    void api.setCompactMode(shouldCompact, {
      height: hudHeight,
      focus: (hudQuick && !canMini && !done) || supplementOpen,
    })
  }, [shouldCompact, hudHeight, hudQuick, canMini, supplementOpen, !!done])

  useEffect(() => {
    if (shouldCompact && hudQuick && !canMini && !done) {
      const timer = setTimeout(() => hudInputRef.current?.focus(), 40)
      return () => clearTimeout(timer)
    }
  }, [hudQuick, canMini, done, shouldCompact])

  useEffect(() => {
    if (supplementOpen) setTimeout(() => supplementInputRef.current?.focus(), 40)
  }, [supplementOpen])

  const showingTarget = !job?.paused && !supplementOpen && (!!job || activeRun)
  useEffect(() => {
    if (api.native) void api.setHighlight(showingTarget).catch(() => {})
  }, [showingTarget])

  // On-demand preview hydration when user toggles "查看窗口预览" on for a zero-copy observation.
  useEffect(() => {
    if (!showPreview || !frame?.observationId || frame.data) return
    let active = true
    api
      .previewObservation(frame.observationId, p.id)
      .then((hydrated) => {
        if (active) setFrame(hydrated)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [showPreview, frame?.observationId, frame?.data, p.id])

  const refresh = () =>
    api
      .windows()
      .then(setChoices)
      .catch((e) => notify(msg(e)))

  useEffect(() => {
    void refresh()
  }, [])

  // Close popovers on outside click
  useEffect(() => {
    function onDocClick(e: MouseEvent) {
      if (winPop && winWrap.current && !winWrap.current.contains(e.target as Node)) setWinPop(false)
      if (plusPop && plusWrap.current && !plusWrap.current.contains(e.target as Node)) setPlusPop(false)
    }
    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [winPop, plusPop])

  function notify(s: string) {
    setMessage(s)
    clearTimeout(timeout.current)
    timeout.current = window.setTimeout(() => setMessage(''), 4500)
  }

  useEffect(() => {
    if (activeThread && page === 0) {
      chatEnd.current?.scrollIntoView({ behavior: 'smooth' })
    }
  }, [activeThread?.id, activeThread?.turns.length, job, busy, page])

  function patch(update: Partial<Project>, title?: string, detail = '') {
    setWs((w) => ({
      ...w,
      projects: w.projects.map((q) =>
        q.id !== p.id
          ? q
          : {
              ...q,
              ...update,
              ...(title
                ? { history: [{ at: Date.now(), task: title, detail }, ...q.history].slice(0, 150) }
                : {}),
            },
      ),
    }))
  }

  function buildTaskBody(
    active: LiveRun,
    taskText: string,
    steps: Step[],
    opts?: {
      checkpoint?: string
      lastFailure?: string
      terminalStatus?: 'done' | 'blocked' | 'stopped' | 'error'
      terminalSummary?: string
    },
  ): TaskResumeBody {
    const progress = active.progress
    const targetNow = targetRef.current
    const checkpoint = opts?.checkpoint ?? active.checkpoint ?? progress?.checkpoint
    const task = sanitizeProgressText(taskText, 1500)
    const revisions = revisionsRef.current.slice(-6).map((r) => sanitizeProgressText(r, 600))
    const changed = (raw: string, clean: string) => raw.replace(/\s+/g, ' ').trim() !== clean
    const failure = opts?.lastFailure || active.lastFailure
    return {
      threadId: threadIdRef.current,
      turnId: active.turnId || uid(),
      task: task || '桌面任务',
      revisions: revisions.filter(Boolean),
      redacted:
        !!active.redacted ||
        changed(taskText, task) ||
        revisions.some((r, i) => changed(revisionsRef.current[i], r)),
      scope: active.scope ?? (globalMode ? 'global' : 'window'),
      ...(targetNow ? { target: { name: targetNow.name, bundle: targetNow.bundle } } : {}),
      ...(active.skillId ? { skillId: active.skillId, skillVersion: active.skillVersion } : {}),
      stages: progress?.stages ?? [],
      currentStage: progress?.current ?? 0,
      ...(checkpoint ? { checkpoint: sanitizeProgressText(checkpoint, 160) } : {}),
      actionCount: Math.max(active.actionCount ?? 0, steps.length),
      waitCount: active.waits ?? 0,
      recentSteps: [],
      recentKinds: [...(active.previousKinds ?? []), ...steps.map((s) => s.kind)].slice(-MAX_RECENT_STEPS),
      verifyOnly: !!active.verifyOnly,
      ...(failure ? { lastReason: sanitizeProgressText(failure, 120) } : {}),
      ...(opts?.terminalStatus ? { terminalStatus: opts.terminalStatus } : {}),
      ...(opts?.terminalSummary ? { terminalSummary: sanitizeProgressText(opts.terminalSummary, 500) } : {}),
    }
  }

  async function syncTaskResume(
    active: LiveRun | undefined,
    status: TaskResumeStatus,
    taskText: string,
    steps: Step[],
    opts?: {
      checkpoint?: string
      lastFailure?: string
      terminalStatus?: 'done' | 'blocked' | 'stopped' | 'error'
      terminalSummary?: string
    },
  ): Promise<TaskResumeRecord | null> {
    if (!active?.runId || active.revision === undefined) return null
    const rec = await api.taskUpdate(
      p.id,
      active.runId,
      active.revision,
      status,
      buildTaskBody(active, taskText, steps, opts),
    )
    if (!rec?.body || rec.revision !== active.revision + 1) throw Error('任务断点写入失败')
    active.revision = rec.revision
    active.actionCount = rec.body.actionCount
    active.pending = rec.body.pending
    active.checkpoint = rec.body.checkpoint
    return rec
  }

  function recordTurn(
    taskText: string,
    steps: Step[],
    status: Turn['status'],
    summary: string,
    opts?: {
      turnId?: string
      threadId?: string
      revisions?: string[]
      skipLive?: boolean
      actionCount?: number
    },
  ): Workspace {
    const active = opts?.skipLive ? undefined : live.current
    const turnId = opts?.turnId || active?.turnId || uid()
    const revisions = (opts?.revisions ?? revisionsRef.current).slice()
    if (active) {
      const evidence = active.feedback
      if (p.learning && status === 'done' && (evidence.candidates.length || evidence.used.size)) {
        setPendingLearning({
          turnId,
          feedback: {
            ...evidence,
            corrected: new Set(),
            used: new Set([...evidence.used].filter((id) => !evidence.corrected.has(id))),
          },
        })
      }
      const outcome = settle(p, evidence, false)
      if (outcome.experiences) patch(outcome)
      endLive()
    }
    const cleanTask = taskText.trim() || '桌面任务'
    const turn: Turn = {
      id: turnId,
      at: Date.now(),
      task: cleanTask,
      ...(revisions.length ? { revisions } : {}),
      app: targetRef.current?.name || (globalMode ? '自动模式' : undefined),
      steps,
      actionCount: opts?.actionCount ?? active?.actionCount ?? steps.length,
      status,
      summary,
    }
    const currentId = opts?.threadId || threadIdRef.current || uid()
    if (!opts?.threadId && !threadIdRef.current) selectThread(currentId)
    const applyTurn = (w: Workspace): Workspace => ({
      ...w,
      projects: w.projects.map((q) => {
        if (q.id !== p.id) return q
        const list = q.threads ?? []
        const existing = list.find((t) => t.id === currentId)
        if (list.some((thread) => thread.turns.some((t) => t.id === turnId))) return q
        const updated: Thread = existing
          ? { ...existing, updatedAt: turn.at, turns: [...existing.turns, turn].slice(-30) }
          : {
              id: currentId,
              title: cleanTask.slice(0, 42),
              updatedAt: turn.at,
              turns: [turn],
            }
        return {
          ...q,
          threads: [updated, ...list.filter((t) => t.id !== currentId)].slice(0, 50),
        }
      }),
    })
    const nextWs = applyTurn(wsRef.current)
    wsRef.current = nextWs
    setWs(applyTurn)
    return nextWs
  }

  async function finishTaskRun(taskText: string, steps: Step[], status: Turn['status'], summary: string) {
    const active = live.current
    const runId = active?.runId
    if (active?.runId && active.revision !== undefined) {
      await syncTaskResume(active, status === 'done' ? 'completed' : 'failed', taskText, steps, {
        lastFailure: status === 'done' ? undefined : summary,
        terminalStatus: status,
        terminalSummary: summary,
      })
    }
    if (live.current !== active) return
    const nextWs = recordTurn(taskText, steps, status, summary, { turnId: active?.turnId })
    runMeta.current.active = false
    if (runId) {
      await api.save(nextWs)
      await api.taskClear(p.id, { runId })
      setResumableTask((cur) => (cur?.runId === runId ? null : cur))
    }
  }

  useEffect(() => {
    let alive = true
    setResumableTask(null)
    void Promise.resolve()
      .then(() => (alive ? api.taskLoad(p.id) : null))
      .then(async (rec) => {
        if (!alive || !rec) return
        if (rec.status === 'completed' || rec.status === 'failed') {
          const summary =
            rec.body.terminalSummary ||
            rec.body.lastReason ||
            (rec.status === 'completed' ? '任务已完成' : '任务已结束')
          const nextWs = recordTurn(
            rec.body.task,
            rec.body.recentSteps,
            rec.body.terminalStatus ?? (rec.status === 'completed' ? 'done' : 'error'),
            summary,
            {
              turnId: rec.body.turnId,
              threadId: rec.body.threadId,
              revisions: rec.body.revisions,
              skipLive: true,
              actionCount: rec.body.actionCount,
            },
          )
          await api.save(nextWs)
          await api.taskClear(p.id, { runId: rec.runId })
          if (alive) setResumableTask(null)
          return
        }
        setResumableTask(rec)
      })
      .catch((e) => {
        if (alive) notify(msg(e))
      })
    return () => {
      alive = false
    }
  }, [p.id])

  function removeThread(id: string) {
    if (threadIdRef.current === id) selectThread(undefined)
    void api.taskClear(p.id, { threadId: id }).catch(() => {})
    setResumableTask((cur) => (cur?.body.threadId === id ? null : cur))
    setWs((w) => ({
      ...w,
      projects: w.projects.map((q) =>
        q.id !== p.id ? q : { ...q, threads: (q.threads ?? []).filter((t) => t.id !== id) },
      ),
    }))
    notify('已删除对话')
  }

  useEffect(() => {
    let active = true
    setSaved('保存中…')
    api
      .save(ws, busy ? 400 : 0)
      .then(() => {
        if (active) setSaved('本地已保存')
      })
      .catch((e) => {
        if (active) {
          setSaved('保存失败')
          notify(msg(e))
        }
      })
    return () => {
      active = false
    }
  }, [ws, busy])

  async function openSupplement() {
    const active = live.current
    if (!active || active.release || !runMeta.current.active || active.input) return
    active.input = 'pausing'
    const token = ++seq.current
    setMiniDismissed(false)
    setActiveRun(true)
    setBusy(true)
    setWaiting('正在暂停')
    setJob(undefined)
    try {
      const deadline = performance.now() + 45000
      while (true) {
        const status = await api.liveControl<{ pending?: boolean }>('pause_for_input', active.ticket)
        if (token !== seq.current) return
        if (!status?.pending) break
        if (performance.now() > deadline) throw Error('等待桌面操作结束超时')
        await new Promise((resolve) => setTimeout(resolve, 30))
        if (token !== seq.current) return
      }
      await active.inFlight?.catch(() => {})
      if (token !== seq.current) return
      active.input = 'editing'
      setSupplementText('')
      setSupplementOpen(true)
      setBusy(false)
      setWaiting('')
    } catch (e) {
      if (token !== seq.current) return
      cancel()
      notify(msg(e))
    }
  }

  function resumeAfterSupplement(extra?: string) {
    const active = live.current
    if (!active || active.input !== 'editing' || !runMeta.current.active) return
    active.input = 'resuming'
    setSupplementOpen(false)
    setSupplementText('')
    if (extra?.trim()) {
      active.progress = undefined
      active.checkpoint = undefined
      revisionsRef.current = [...revisionsRef.current, extra.trim()].slice(-6)
      setRevisionCount(revisionsRef.current.length)
    }
    setActiveRun(true)
    void work(
      '应用补充要求',
      async (token) => {
        const resumed = await api.liveControl<{ ticket: number }>('resume_from_input', active.ticket)
        if (token !== seq.current) {
          void api.liveControl('disarm', resumed.ticket)
          return
        }
        active.ticket = resumed.ticket
        active.input = undefined
        active.surfaceRetries = 0
        active.using = undefined
        active.interrupted = undefined
        setWaiting('正在重新观察窗口')
        const shot = await observe(token)
        const meta = runMeta.current
        await think(
          token,
          meta.task,
          meta.steps,
          shot,
          active.continuous && !active.uncertain,
          undefined,
          active.uncertain ? 'unknown' : undefined,
        )
      },
      true,
    )
  }

  function handleHudToggle() {
    if (teaching || live.current?.release) {
      setMiniDismissed(false)
      return
    }
    if (runMeta.current.active && live.current) {
      if (supplementOpen) {
        supplementInputRef.current?.focus()
        return
      }
      void openSupplement()
      return
    }
    if (locked || demo.length || draft || menu) {
      setMiniDismissed(false)
      return
    }
    setMiniDismissed(false)
    if (hudQuick) void api.setCompactMode(true, { height: hudHeight, focus: true })
    setHudQuick(true)
    setMessage('')
    setDone('')
    setTimeout(() => hudInputRef.current?.focus(), 40)
  }

  const callbacks = useRef({
    signal: (_e: LiveSignal) => {},
    stop: () => {},
    dismissInput: (): boolean => false,
    hudToggle: () => {},
  })
  callbacks.current = {
    signal: liveSignal,
    stop: () => cancel(),
    hudToggle: handleHudToggle,
    dismissInput: () => {
      if (paramSkill) {
        setParamSkill(undefined)
        setParamValues({})
        return true
      }
      if (scopePrompt) {
        setScopePrompt(undefined)
        return true
      }
      if (supplementOpen) {
        resumeAfterSupplement()
        return true
      }
      if (hudQuick && !canMini) {
        setHudQuick(false)
        return true
      }
      return false
    },
  }

  useEffect(() => {
    const liveEvents = api.on<LiveSignal>('live-teach', (signal) => callbacks.current.signal(signal))
    const a = api.on('stop', () => callbacks.current.stop())
    const c = api.on('hud-toggle', () => callbacks.current.hudToggle())
    function escape(e: KeyboardEvent) {
      if (e.isComposing || e.keyCode === 229 || e.defaultPrevented) return
      if (e.key === 'Escape') {
        if (callbacks.current.dismissInput()) {
          e.preventDefault()
          return
        }
        setWinPop(false)
        setPlusPop(false)
        setDrawer(false)
        setScopePrompt(undefined)
        callbacks.current.stop()
      }
      if ((api.windowsHost ? e.ctrlKey : e.metaKey) && e.shiftKey && e.code === 'KeyK') {
        setWinPop(false)
        setPlusPop(false)
        setDrawer(false)
        setScopePrompt(undefined)
        callbacks.current.stop()
      }
      if (api.native && (api.windowsHost ? e.ctrlKey : e.metaKey) && e.shiftKey && e.code === 'KeyJ') {
        e.preventDefault()
        callbacks.current.hudToggle()
      }
    }
    window.addEventListener('keydown', escape)
    return () => {
      liveEvents?.()
      a?.()
      c?.()
      window.removeEventListener('keydown', escape)
    }
  }, [])

  function endLive() {
    const active = live.current
    live.current = undefined
    active?.release?.()
    if (active) void api.liveControl('disarm', active.ticket).catch(() => {})
    setArmed(undefined)
    setTeaching(undefined)
    setSupplementOpen(false)
    setSupplementText('')
    revisionsRef.current = []
    setRevisionCount(0)
    setTakeoverNote('')
    takeoverNoteRef.current = ''
  }

  function liveSignal(event: LiveSignal) {
    const active = live.current
    if (!active || active.ticket !== event.ticket || !runMeta.current.active) return
    if (!event.pressed) {
      if (active.keyboard) active.release?.()
      return
    }
    if (active.release) return
    active.input = undefined
    const released = new Promise<void>((resolve) => {
      active.release = resolve
    })
    active.keyboard = event.keyboard
    setSupplementOpen(false)
    setJob(undefined)
    setActiveRun(true)
    setTeaching('waiting')
    setTakeoverNote('')
    takeoverNoteRef.current = ''
    void work(
      '正在交接',
      async (token) => {
        type Ready = { pending?: boolean; target?: Target; recording: boolean }
        let ready: Ready
        do {
          ready = await api.liveControl<Ready>('ready', active.ticket)
          if (token !== seq.current) return
          if (ready.pending) await new Promise((resolve) => setTimeout(resolve, 30))
          if (token !== seq.current) return
        } while (ready.pending)
        setTarget(ready.target ?? undefined)
        setTeaching(event.keyboard ? 'held' : 'latched')
        setWaiting(ready.recording ? '你正在操作' : '已暂停，仅重新观察')
        await released
        if (token !== seq.current) return
        setTeaching('waiting')
        const result = await api.liveControl<{ ticket: number; steps: PointerSample[] }>(
          'finish',
          active.ticket,
        )
        if (token !== seq.current) {
          void api.liveControl('disarm', result.ticket)
          return
        }
        active.ticket = result.ticket
        active.surfaceRetries = 0
        active.release = undefined
        const events = gestures(result.steps)
        if (events.length && active.using) active.feedback.corrected.add(active.using)
        active.using = undefined
        const userNote = takeoverNoteRef.current.trim().slice(0, 140)
        active.progress = undefined
        active.checkpoint = undefined
        active.correction = {
          events,
          interrupted: active.interrupted,
          ...(userNote ? { note: userNote } : {}),
          learn:
            !!p.learning &&
            ready.recording &&
            result.steps.length < 40 &&
            events.length > 0 &&
            events.length < 20,
        }
        active.interrupted = undefined
        setTakeoverNote('')
        takeoverNoteRef.current = ''
        setTeaching(undefined)
        setWaiting('正在观察窗口…')
        const shot = await observe(token)
        const meta = runMeta.current
        await think(
          token,
          meta.task,
          meta.steps,
          shot,
          active.continuous && !active.uncertain,
          undefined,
          active.uncertain ? 'unknown' : undefined,
        )
      },
      true,
    )
  }

  function disconnect() {
    endLive()
    setConnected(false)
    setFrame(undefined)
    chooseSkill('')
    setJob(undefined)
    if (globalMode) setTarget(undefined)
    if (api.native) void api.desktop('disconnect', p.id).catch(() => {})
  }

  function cancel() {
    setMenu(false)
    setParamSkill(undefined)
    setScopePrompt(undefined)
    setActiveRun(false)
    setMiniDismissed(false)
    setSupplementOpen(false)
    setSupplementText('')
    revisionsRef.current = []
    setRevisionCount(0)
    seq.current++
    if (connectingRun.current) {
      const runId = connectingRun.current
      connectingRun.current = undefined
      void api.taskClear(p.id, { runId }).catch((e) => notify(msg(e)))
      setResumableTask((cur) => (cur?.runId === runId ? null : cur))
    }
    if (runMeta.current.active) {
      const activeRunId = live.current?.runId
      recordTurn(runMeta.current.task, runMeta.current.steps, 'stopped', '已手动停止')
      if (activeRunId) {
        void api.taskClear(p.id, { runId: activeRunId }).catch(() => {})
        setResumableTask((cur) => (cur?.runId === activeRunId ? null : cur))
      }
      runMeta.current = { task: '', steps: [], active: false, failures: 0 }
    }
    if (recording) {
      setRecording(false)
      clearDemo()
    }
    if (locked || connected) {
      api.stop()
      patch({}, '停止任务', '已取消后续操作，已经派发的动作无法撤销')
      setBusy(false)
      setWaiting('')
      disconnect()
      notify('已停止')
    }
  }

  function clearDemo() {
    setAdding(false)
    setDemo([])
    setCleanedDemo(undefined)
    setShowRawDemo(false)
    setFuseTarget(undefined)
    setHints({})
    snapshot.current = { after: 0, buttons: [] }
    annotate('')
    setStroke({ kind: 'click', x: 500, y: 500 })
  }

  function changePage(next: number) {
    if (locked) return notify('请先停止或完成任务')
    if (demo.length && page !== next) return notify('请生成草稿或清空示范')
    if (draft && page !== next) return notify('请先保存或退出编辑')
    setExperienceTab(false)
    setPage(next)
    setDrawer(false)
    setPlusPop(false)
    setWinPop(false)
    setAdding(false)
    chooseSkill('')
    setMenu(false)
    setDone('')
  }

  function switchProject(id: string, added?: Project) {
    seq.current++
    disconnect()
    clearDemo()
    setGlobalMode(true)
    setParamSkill(undefined)
    setParamValues({})
    setScopePrompt(undefined)
    selectThread(undefined)
    setTarget(undefined)
    setWs({ current: id, projects: added ? [...ws.projects, added] : ws.projects })
    setTask('')
    setPendingLearning(undefined)
    include(false)
    setMenu(false)
    setDrawer(false)
    setDone('')
    setPage(added ? 3 : 0)
    setName('')
  }

  function removeProject(id: string) {
    const targetProj = ws.projects.find((q) => q.id === id)
    if (!targetProj || targetProj.standalone) return
    const nextCurrent = ws.current === id ? globalSpace.id : ws.current
    if (ws.current === id) {
      seq.current++
      disconnect()
      clearDemo()
      setGlobalMode(true)
      setParamSkill(undefined)
      setParamValues({})
      setScopePrompt(undefined)
      selectThread(undefined)
      setTask('')
      setDone('')
      setPendingLearning(undefined)
      setTarget(undefined)
    }
    void api.taskClear(id).catch(() => {})
    setResumableTask((cur) => (cur?.projectId === id ? null : cur))
    setWs({ current: nextCurrent, projects: ws.projects.filter((q) => q.id !== id) })
    notify('已删除项目')
  }

  async function readFile(file?: File) {
    if (!file) return
    try {
      if (file.size > 2_000_000) throw Error('文件过大')
      const q = api.fromText(await file.text())
      switchProject(q.id, q)
      notify('已导入，所有技能需重新审核')
    } catch (e) {
      notify(msg(e))
    }
  }

  async function work(label: string, fn: (id: number) => Promise<void>, takeover = false) {
    if (busy && !takeover) return
    setPendingLearning(undefined)
    const token = ++seq.current
    setBusy(true)
    setWaiting(label)
    setDone('')
    try {
      await fn(token)
    } catch (e) {
      if (token === seq.current) {
        const text = msg(e)
        const raw = e instanceof Error ? e.message : String(e)
        if ((e instanceof Error ? e.message : String(e)) === 'LIVE_INTERRUPTED' && live.current && !takeover)
          return
        let resumableSaved: TaskResumeRecord | null = null
        if (runMeta.current.active) {
          const active = live.current
          if (active?.runId && active.revision !== undefined) {
            // Dispatch may have committed in Rust even if its IPC reply never arrived.
            const cls = classifyInterruption(e, active.pending)
            try {
              if (!cls.resumable) {
                await finishTaskRun(runMeta.current.task, runMeta.current.steps, 'error', text)
              } else {
                active.verifyOnly = !!(active.verifyOnly || active.uncertain || active.pending)
                active.lastFailure = cls.reason
                resumableSaved = await syncTaskResume(
                  active,
                  active.verifyOnly ? 'needs_verify' : 'interrupted',
                  runMeta.current.task,
                  runMeta.current.steps,
                )
              }
            } catch {
              resumableSaved = await api.taskLoad(p.id).catch(() => null)
            }
            if (token !== seq.current) return
            endLive()
            if (resumableSaved && !['completed', 'failed'].includes(resumableSaved.status))
              setResumableTask(resumableSaved)
            runMeta.current = { task: '', steps: [], active: false, failures: 0 }
          } else {
            recordTurn(runMeta.current.task, runMeta.current.steps, 'error', text)
            runMeta.current = { task: '', steps: [], active: false, failures: 0 }
          }
        }
        setRecording(false)
        setJob(undefined)
        notify(resumableSaved ? `${text}（可点击「继续任务」恢复）` : text)
        patch({}, label, text)
        if (label === '连接 DSH' || fatalSessionError(raw) || raw.includes('请先连接目标窗口')) disconnect()
      }
    } finally {
      if (token === seq.current) {
        setBusy(false)
        setWaiting('')
        setActiveRun(false)
      }
    }
  }

  async function observe(
    id: number,
    t = targetRef.current,
    isGlobal = live.current?.scope ? live.current.scope === 'global' : globalMode,
    withImage = showPreviewRef.current,
  ) {
    const endPerf = startPerf('ui.observe')
    const next = await api.desktop<Frame>('observe', p.id, isGlobal ? undefined : t, {
      includeImage: withImage,
      highlight: runMeta.current.active,
      ticket: live.current?.ticket,
    })
    if (id !== seq.current) throw Error('已停止')
    endPerf({
      mime: next.mimeType,
      bytes: next.bytes ?? next.data?.length ?? 0,
      inline: !!next.data,
    })
    if (isGlobal && next.unbound) setTarget(undefined)
    setFrame(next)
    return next
  }

  function connectWindow(t = target) {
    if (!t) return
    if (
      connected &&
      !globalMode &&
      t.id === target?.id &&
      t.pid === target?.pid &&
      t.bundle === target.bundle
    ) {
      disconnect()
      return
    }
    setWinPop(false)
    void work('连接 DSH', async (id) => {
      await api.desktop('connect', p.id, t)
      if (seq.current !== id) return
      await observe(id, t, false)
      setConnected(true)
      patch({}, '已连接', t.name + ' · 窗口 #' + t.id)
    })
  }

  function connectGlobal() {
    if (connected && globalMode) {
      disconnect()
      setTarget(undefined)
      return
    }
    setWinPop(false)
    void work('连接 DSH', async (id) => {
      await api.desktop('connect_global', p.id)
      if (seq.current !== id) return
      setTarget(undefined)
      setConnected(true)
      await observe(id, undefined, true)
      patch({}, '已开启全局模式', '按需切换常规桌面应用')
    })
  }

  function selectGlobalMode() {
    if (globalMode) {
      setWinPop(false)
      return
    }
    disconnect()
    setDone('')
    setTarget(undefined)
    setGlobalMode(true)
    setWinPop(false)
  }

  function pickWindow(w: Target) {
    if (!globalMode && target?.id === w.id && target?.pid === w.pid) return
    disconnect()
    setDone('')
    setGlobalMode(false)
    setTarget(w)
    if (p.allowed === w.bundle) connectWindow(w)
  }

  function grantWindow(t = target) {
    if (!t) return
    disconnect()
    patch(
      { allowed: p.allowed === t.bundle ? '' : t.bundle },
      p.allowed === t.bundle ? '已撤销授权' : '已授权应用',
      t.name,
    )
    if (p.allowed !== t.bundle) {
      // Persist this explicit grant before native verification, including on fast IPC.
      void work('连接 DSH', async (token) => {
        setWinPop(false)
        await api.save({
          ...ws,
          projects: ws.projects.map((q) => (q.id === p.id ? { ...q, allowed: t.bundle } : q)),
        })
        if (token !== seq.current) return
        await api.desktop('connect', p.id, t)
        if (token !== seq.current) return
        setConnected(true)
      })
    }
  }

  async function replan(token: number, previous: Job, continuous: boolean, change: SurfaceChange) {
    const active = live.current
    const uncertain = change === 'unknown'
    if (!previous.ai || !active)
      throw Error(
        uncertain ? '上一步结果未确认，已停止回放，请核对窗口' : '界面已变化，已停止回放，请核对窗口',
      )
    active.using = undefined
    active.interrupted = undefined
    if (uncertain) {
      active.continuous = false
      active.uncertain = true
    }
    setActiveRun(true)
    setJob(undefined)
    setWaiting('界面已变化，正在重新观察')
    if (change !== 'batch_interrupted') {
      const retries = (active.surfaceRetries ?? 0) + 1
      if (retries > 2) throw Error('界面连续变化，已停止执行，请等窗口稳定后重试')
      active.surfaceRetries = retries
      await new Promise((resolve) => setTimeout(resolve, 100 * retries))
      if (token !== seq.current) return
    }
    const shot = await observe(token)
    await think(token, previous.title, previous.history, shot, continuous && !uncertain, undefined, change)
  }

  async function verifyButton(token: number, name: string, next?: Step) {
    setWaiting('核对「' + name + '」')
    for (const delay of [0, 120, 270, 550, 900]) {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
      if (token !== seq.current) return false
      const check = await api.desktop<ReadyCheck>(
        'check_ready',
        p.id,
        globalMode ? undefined : targetRef.current,
      )
      if (token !== seq.current) return false
      if (check?.ready !== true || check.foreground !== true) throw Error('目标窗口已失焦，已停止核对')
      if (check.surfaceChanged) {
        if (next && next.kind !== 'button' && next.kind !== 'switch')
          throw Error('界面已变化，已停止后续步骤')
        await observe(token)
      }
      if (token !== seq.current) return false
      const controls = await api.desktop<ButtonHint[]>(
        'buttons',
        p.id,
        globalMode ? undefined : targetRef.current,
      )
      if (token !== seq.current) return false
      if (controls.filter((b) => b.name === name).length === 1) return true
    }
    throw Error('未找到唯一的「' + name + '」，请核对上一步结果')
  }

  async function dispatchStep(token: number, currentJob: Job, continuous: boolean): Promise<void> {
    if (token !== seq.current || !runMeta.current.active) return
    const active = live.current
    const scopedTarget = (active?.scope ? active.scope === 'global' : globalMode)
      ? undefined
      : targetRef.current
    const step = currentJob.steps[0]
    const remaining = currentJob.steps.slice(1)
    const hasMore = remaining.length > 0
    setWaiting('正在执行')
    const endExec = startPerf('ui.execute')
    const actionId = currentJob.ai && active?.runId ? uid() : undefined
    const actionOrdinal =
      currentJob.ai && active?.runId ? (active.actionCount ?? currentJob.history.length) + 1 : undefined
    const pending = api.desktop<DispatchResult>('execute', p.id, scopedTarget, {
      action: step,
      ticket: active?.ticket,
      ...(currentJob.ai && active?.runId
        ? {
            runId: active.runId,
            actionId,
            actionOrdinal,
            taskRevision: active.revision,
            verifyOnly: !!active.verifyOnly,
          }
        : {}),
    })
    if (active) active.inFlight = pending
    let res: DispatchResult
    try {
      res = await pending
    } catch (error) {
      if (active && token !== seq.current && String(error) !== 'LIVE_INTERRUPTED') {
        active.uncertain = true
        active.continuous = false
      }
      throw error
    } finally {
      if (active?.inFlight === pending) active.inFlight = undefined
    }
    endExec({ kind: step.kind, ai: currentJob.ai, remaining: remaining.length })
    if (active && typeof res?._taskRevision === 'number') active.revision = res._taskRevision
    if (active && typeof res?._actionCount === 'number') active.actionCount = res._actionCount
    if (token !== seq.current) {
      if (active && active === live.current && (active.release || active.input)) {
        if (res?.dispatched === true) {
          runMeta.current.steps = [...currentJob.history, step]
          if (step.kind === 'switch' && res.target) setTarget(res.target)
        } else if (res?.dispatched !== false || res.outcomeUnknown) {
          active.uncertain = true
          active.continuous = false
          active.verifyOnly = true
          active.firstActionRequiresConfirm = true
        }
      }
      return
    }
    if (res?.surfaceChanged && res.outcomeUnknown) {
      if (active?.runId) {
        const saved = await api.taskLoad(p.id)
        if (token !== seq.current) return
        if (saved?.runId === active.runId) active.pending = saved.body.pending
      }
      if (active) {
        active.verifyOnly = true
        active.firstActionRequiresConfirm = true
        active.continuous = false
      }
      return replan(token, currentJob, false, 'unknown')
    }
    if (res?.surfaceChanged && res.dispatched === false)
      return replan(token, currentJob, continuous, 'not_dispatched')
    if (res?.dispatched !== true) throw Error('操作未派发，已停止执行')
    if (active) {
      active.surfaceRetries = 0
      active.uncertain = false
      active.firstActionRequiresConfirm = false
    }
    if (active?.interrupted && currentJob.plannedView)
      noteDispatch(
        active.attempts,
        actionOrdinal ?? currentJob.history.length + 1,
        active.interrupted,
        currentJob.plannedView,
      )
    if (active?.using) active.feedback.used.add(active.using)
    if (step.kind === 'switch') {
      if (!res.target) throw Error('未识别目标窗口，已停止执行')
      setTarget(res.target)
    }
    const activeName = targetRef.current?.name || '全局模式'
    patch({}, activeName, '已批准并派发 · ' + describe(step, true))
    const history = [...currentJob.history, step]
    runMeta.current.steps = history
    if (active) active.actionCount = Math.max(active.actionCount ?? 0, history.length)

    // Adaptive wait based on action type instead of a fixed 250ms sleep.
    const delay = stepDelayMs(step, hasMore && step.kind !== 'switch')
    const endWait = startPerf('ui.wait')
    await new Promise((resolve) => setTimeout(resolve, delay))
    endWait({ kind: step.kind, delayMs: delay })
    if (token !== seq.current) return

    const expected = currentJob.checks?.[currentJob.history.length]
    if (expected && !(await verifyButton(token, expected, remaining[0]))) return
    if (hasMore) {
      if (!targetRef.current) throw Error('目标窗口已断开，已停止执行')
      const check = await api.desktop<ReadyCheck>('check_ready', p.id, scopedTarget, {
        ticket: active?.ticket,
      })
      if (token !== seq.current) return
      if (check?.ready !== true || check.foreground !== true) throw Error('目标窗口已变化或失焦，已停止执行')
      // A named action can be resolved afresh on the new surface, unlike a stale coordinate.
      const canRelocate = check.surfaceChanged === true && !currentJob.ai && remaining[0].kind === 'button'
      if (canRelocate) await observe(token)
      if (token !== seq.current) return
      if (check.surfaceChanged === false || canRelocate) {
        const nextJob = { ...currentJob, plannedView: undefined, steps: remaining, history }
        setJob(nextJob)
        if (continuous) await dispatchStep(token, nextJob, true)
        return
      }
      if (check.surfaceChanged !== true) throw Error('无法确认当前窗口，已停止执行')
      runMeta.current.failures++
      return replan(token, { ...currentJob, history }, continuous, 'batch_interrupted')
    }
    runMeta.current.failures = 0

    if (currentJob.ai) {
      setWaiting('正在观察窗口…')
      const shot = await observe(token)
      await think(token, currentJob.title, history, shot, continuous, currentJob.checkpoint)
      return
    }

    // Skill replay completed: refresh preview only if user currently has preview panel open.
    if (showPreviewRef.current) {
      await observe(token).catch(() => {})
      if (token !== seq.current) return
    }
    const summary = expected ? '已核对「' + expected + '」' : '已派发 ' + history.length + ' 步，请核对结果'
    if (currentJob.skillId)
      patch({
        skills: p.skills.map((s) =>
          s.id === currentJob.skillId
            ? {
                ...s,
                stats: {
                  runs: (s.stats?.runs ?? 0) + 1,
                  successes: (s.stats?.successes ?? 0) + (expected ? 1 : 0),
                  lastRunAt: Date.now(),
                },
              }
            : s,
        ),
      })
    recordTurn(currentJob.title, history, 'done', summary)
    runMeta.current = { task: '', steps: [], active: false, failures: 0 }
    setJob(undefined)
    setTask('')
    setDone(summary)
  }

  async function think(
    token: number,
    title: string,
    history: Step[],
    shot: Frame,
    continuous = false,
    checkpoint?: string,
    surfaceChange?: SurfaceChange,
  ): Promise<void> {
    if (token !== seq.current) return
    setWaiting('正在判断下一步…')
    const isGlobal = live.current?.scope ? live.current.scope === 'global' : globalMode
    const needWins =
      isGlobal && (!history.length || !targetRef.current || history[history.length - 1]?.kind === 'switch')
    const liveWins = needWins ? await api.windows().catch(() => choices) : isGlobal ? choices : undefined
    if (token !== seq.current) return
    if (needWins && liveWins) setChoices(liveWins)
    const priorTurns = (threads.find((t) => t.id === threadIdRef.current)?.turns ?? [])
      .slice(-3)
      .map((t) => ({ task: [t.task, ...(t.revisions ?? [])].join('\n').slice(-1800), summary: t.summary }))
    const reasoningEffort = selectReasoningEffort({
      failures: runMeta.current.failures,
      history,
      hasSkill: !!live.current?.reference,
    })
    const endPlan = startPerf('ui.plan')
    const active = live.current
    const currentTarget = targetRef.current
    const correction = active?.correction
    const lastDemo = active?.lastDemo
    const revisions = revisionsRef.current
    const recallQuery = revisions.length ? revisions[revisions.length - 1] : title
    const experiences = active ? recall(p, currentTarget, recallQuery, active.feedback) : []
    const actionCount = Math.max(history.length, active?.actionCount ?? 0)
    if (active?.uncertain) active.verifyOnly = true
    const resumeCtx =
      active?.resumed || active?.verifyOnly
        ? buildResumeContext(undefined, {
            pending: active.verifyOnly ? active.pending : undefined,
            verifyOnly: !!active.verifyOnly,
            resumed: !!active.resumed,
            actionCount,
          })
        : undefined
    const planPayload = fitPayloadBudget({
      ...context(p, title, currentTarget, history, active?.reference, {
        globalMode: isGlobal,
        windows: liveWins,
        priorTurns,
        reasoningEffort,
        waits: active?.waits,
        recentAttempts: active?.attempts,
        checkpoint,
        revisions,
        actionCount,
        taskProgress: active?.progress,
        verifyOnly: active?.verifyOnly,
      }),
      ...(resumeCtx
        ? {
            resumeContext: {
              ...resumeCtx,
              ...(active?.redacted ? { redacted: true } : {}),
              ...(active?.lastFailure ? { lastReason: sanitizeProgressText(active.lastFailure, 120) } : {}),
            },
          }
        : {}),
      ...(experiences.length ? { experiences } : {}),
      ...(surfaceChange ? { surfaceChange } : {}),
      ...(correction ? { correction } : {}),
      ...(!correction && lastDemo && lastDemo.bundle === currentTarget?.bundle
        ? { lastCorrection: { afterStep: lastDemo.afterStep, events: lastDemo.events } }
        : {}),
    })
    const raw = await api.plan(planPayload, shot, p.id, active?.ticket)
    if (token !== seq.current) return
    const { response, lesson, usedExperience, progress } = readPlan(raw)
    if (
      shot.unbound &&
      ('done' in response ||
        'verified' in response ||
        ('actions' in response && response.action.kind !== 'switch'))
    )
      throw Error('请先选择原目标窗口')
    if (active?.completionRetry && !('done' in response)) throw Error('阶段进度仍未确认，请核对当前界面')
    if ('verified' in response && !active?.verifyOnly) throw Error('未请求核对，请重新观察')
    if (active?.verifyOnly && ('actions' in response || 'blocked' in response)) {
      throw Error('上一步可能已执行，请核对原窗口后再继续')
    }
    if (active) {
      if (progress) active.progress = mergeProgress(active.progress, progress)
      if (currentTarget && correction?.events.length)
        active.lastDemo = {
          bundle: currentTarget.bundle,
          afterStep: actionCount,
          events: correction.events,
        }
      if (currentTarget && correction?.learn) {
        const learned = makeExperience(lesson, currentTarget, correction.events)
        if (learned) active.feedback.candidates.push(learned)
      }
      active.correction = undefined
      active.using = 'actions' in response ? experiences.find((e) => e.id === usedExperience)?.id : undefined
      active.interrupted = 'actions' in response ? response.reason : undefined
    }
    endPlan({
      effort: reasoningEffort,
      batchSize: 'actions' in response ? response.actions.length : 0,
    })
    if ('verified' in response) {
      if (!active?.runId || active.revision === undefined || !shot.observationId) throw Error('核对画面无效')
      const reviewed = await api.taskReview(
        p.id,
        active.runId,
        active.revision,
        active.ticket,
        shot.observationId,
      )
      if (token !== seq.current || live.current !== active) return
      if (reviewed?.status !== 'running' || reviewed.revision !== active.revision + 1)
        throw Error('核对请求已过期')
      active.revision = reviewed.revision
      active.verifyOnly = false
      active.pending = undefined
      active.uncertain = false
      active.firstActionRequiresConfirm = true
      active.checkpoint = undefined
      return think(token, title, history, await observe(token), false)
    }
    if ('done' in response && hasContradictoryDone(response, active?.progress) && active) {
      if (active.completionRetry) throw Error('仍有未完成阶段，请核对当前界面')
      active.completionRetry = true
      active.verifyOnly = true
      await syncTaskResume(active, 'needs_verify', title, history)
      if (token !== seq.current) return
      return think(
        token,
        title,
        history,
        await observe(token),
        continuous,
        '请从当前界面逐项核对未完成阶段，完成时更新全部阶段状态',
      )
    }
    const limit =
      planLimit(response, actionCount, active?.waits ?? 0) ??
      ('actions' in response &&
      active &&
      repeatingClick(active.attempts, history, response.action, shot.viewStamp, actionCount)
        ? '连续点击后界面没有变化，已停止重复操作。'
        : undefined)
    if (limit) {
      await finishTaskRun(title, history, 'stopped', limit)
      runMeta.current = { task: '', steps: [], active: false, failures: 0 }
      setDone(limit)
      setTask('')
      setJob(undefined)
      return
    }
    if ('wait' in response) {
      if (!active) throw Error('任务已停止')
      active.waits = (active.waits ?? 0) + 1
      await syncTaskResume(active, active.verifyOnly ? 'needs_verify' : 'running', title, history, {
        checkpoint,
      })
      setWaiting('等待界面就绪')
      await new Promise((resolve) => setTimeout(resolve, 800))
      if (token !== seq.current || live.current !== active) return
      await think(token, title, history, await observe(token), continuous, checkpoint, surfaceChange)
      return
    }
    if ('actions' in response) {
      if (active) {
        active.completionRetry = false
        await syncTaskResume(active, 'running', title, history, {
          checkpoint: response.checkpoint ?? '',
        })
      }
      if (token !== seq.current || live.current !== active) return
      const needConfirm = !!active?.firstActionRequiresConfirm
      const nextJob: Job = {
        title,
        plannedView: shot.viewStamp,
        steps: response.actions,
        checkpoint: response.checkpoint,
        reason:
          needConfirm && !active?.resumed
            ? '已核对上一步，请确认。' + response.reason
            : needConfirm && active?.resumed
              ? '任务已恢复，请确认下一步。' + response.reason
              : response.reason,
        ai: true,
        history,
        paused: false,
      }
      setJob(nextJob)
      if (continuous && !needConfirm && !(shot.unbound && history.length)) {
        await dispatchStep(token, nextJob, true)
      }
    } else {
      const info = 'done' in response ? '模型报告 · ' + response.done : '已停止 · ' + response.blocked
      await finishTaskRun(title, history, 'done' in response ? 'done' : 'blocked', info)
      runMeta.current = { task: '', steps: [], active: false, failures: 0 }
      setDone(info)
      setTask('')
      patch({}, 'DeepSeek Flash', 'done' in response ? '模型报告已完成，待人工核对' : '模型主动停止')
      setJob(undefined)
    }
  }

  function runSkillUnified(s: Skill, steps: Step[], forceGlobal = false) {
    if (s.semanticSteps?.some((item) => item.target?.role === 'drag'))
      throw Error('技能含未支持的拖动，请先编辑相应步骤')
    const scope = forceGlobal || globalMode ? 'global' : 'window'
    const launch = resolveSkillLaunchPlan(s, steps, {
      scope,
      target: forceGlobal ? undefined : targetRef.current,
    })
    if (launch.mode === 'blocked') {
      throw Error(launch.reason || '无法运行此技能')
    }
    if (launch.mode === 'needs_scope_switch') {
      setScopePrompt({
        skill: s,
        steps,
        requiredApp: api.appLabel(launch.requiredApp || s.bundle),
      })
      return
    }
    const checks = launch.steps.map((step) => s.semanticSteps?.[steps.indexOf(step)]?.verifyButton)
    if (api.windowsHost && (checks.some(Boolean) || steps.some((s) => s.kind === 'button')))
      throw Error('该技能需要按名称定位控件，请在 macOS 运行或调整技能')
    const enqueue = () => queue(s.name, launch.steps, true, { checks, skillId: s.id }, scope === 'global')
    if (forceGlobal && !globalMode) {
      disconnect()
      setTarget(undefined)
      setGlobalMode(true)
    }
    if ((forceGlobal || globalMode) && (!connected || (forceGlobal && !globalMode))) {
      void work('连接 DSH', async (token) => {
        await api.desktop('connect_global', p.id)
        if (seq.current !== token) return
        setTarget(undefined)
        setConnected(true)
        enqueue()
      })
      return
    }
    if (!forceGlobal && !globalMode && !connected && target && allowed) {
      void work('连接 DSH', async (token) => {
        await api.desktop('connect', p.id, target)
        if (seq.current !== token) return
        setConnected(true)
        enqueue()
      })
      return
    }
    if (scope === 'window' && !allowed) {
      setHudQuick(false)
      setWinPop(true)
      throw Error('请先授权所选应用')
    }
    enqueue()
  }

  function start(overrideText?: string) {
    const text = (overrideText !== undefined ? overrideText : task).trim()
    if (locked) return
    if (!text && selectedSkill) {
      try {
        const steps = selectedSkill.versions.at(-1)!
        if (params(steps).length) {
          setParamValues({})
          setParamSkill(selectedSkill)
          return
        }
        runSkillUnified(selectedSkill, steps)
      } catch (e) {
        notify(msg(e))
      }
      return
    }
    if (!text) return
    if (!globalMode && (!target || !allowed)) {
      setHudQuick(false)
      setWinPop(true)
      notify('请先选择并授权目标窗口')
      return
    }
    if (selectedSkill && !cloud) {
      notify('使用自然语言调整技能时请选择 DeepSeek Flash')
      return
    }
    if (cloud) {
      if (resumableTask) return notify('请先继续或放弃未完成任务')
      if (!keyReady) {
        notify('请先在设置中填写 DeepSeek API Key')
        return
      }
      if (!consent) {
        notify('请先在设置中开启「允许读屏」')
        return
      }
      setResumableTask(null)
      revisionsRef.current = []
      setRevisionCount(0)
      runMeta.current = { task: text, steps: [], active: true, failures: 0 }
      setActiveRun(true)
      setMiniDismissed(false)
      const runId = uid()
      const turnId = uid()
      const skillId = selectedSkill?.id
      void work(connected ? '分析任务' : '连接 DSH', async (token) => {
        if (!globalMode && target && !connected) {
          await api.desktop('connect', p.id, target)
          if (seq.current !== token) return
          setConnected(true)
        }
        if (globalMode && !connected) {
          await api.desktop('connect_global', p.id)
          if (seq.current !== token) return
          setTarget(undefined)
          setConnected(true)
          patch({}, '已开启全局模式', '按需切换常规桌面应用')
        }
        const version = selectedSkill ? await skillVersion(selectedSkill) : undefined
        if (token !== seq.current) return
        const arm = await api.liveControl<{ ticket: number; registered: boolean }>(
          'arm',
          undefined,
          liveKey,
          { project: p.id, runId },
        )
        if (seq.current !== token) {
          void api.liveControl('disarm', arm.ticket)
          return
        }
        if (!threadIdRef.current) selectThread(uid())
        const active: LiveRun = {
          attempts: [],
          ticket: arm.ticket,
          continuous: autoRun,
          feedback: feedback(),
          runId,
          turnId,
          actionCount: 0,
          skillId,
          skillVersion: version,
          reference: selectedSkill,
          scope: globalMode ? 'global' : 'window',
        }
        live.current = active
        const created = await api.taskCreate(p.id, runId, 'running', buildTaskBody(active, text, []))
        if (seq.current !== token) {
          void api.taskClear(p.id, { runId })
          return
        }
        if (created?.runId !== runId || created.revision !== 1) throw Error('无法创建任务断点')
        active.revision = created.revision
        setArmed(arm.registered ? 'key' : 'button')
        await think(token, text, [], await observe(token, targetRef.current, globalMode), autoRun)
      })
    } else {
      if (globalMode && !target) {
        notify('本地指令需要先在左上角指定一个窗口')
        return
      }
      try {
        const step = localTask(text)
        if (!connected && !globalMode && target) {
          void work('连接 DSH', async (token) => {
            await api.desktop('connect', p.id, target)
            if (seq.current !== token) return
            setConnected(true)
            queue(text, [step], true)
          })
        } else queue(text, [step])
      } catch (e) {
        notify(msg(e))
      }
    }
  }

  function queue(
    title: string,
    steps: Step[],
    ready = connected,
    skill?: Pick<Job, 'skillId' | 'checks'>,
    isGlobal = globalMode,
  ) {
    if (!ready || (!isGlobal && !targetRef.current)) throw Error('请先在左上角连接目标窗口或开启全局模式')
    // A full-length skill can have an additional app preparation step.
    const safe =
      steps.length === MAX_SKILL_STEPS + 1 && steps[0]?.kind === 'switch'
        ? [...validate(steps.slice(0, 1)), ...validate(steps.slice(1))]
        : validate(steps)
    runMeta.current = { task: title, steps: [], active: true, failures: 0 }
    setMiniDismissed(false)
    setPage(0)
    setDrawer(false)
    setDone('')
    setJob({
      title,
      ...skill,
      steps: safe,
      history: [],
      reason: '请确认目标窗口和焦点仍然正确。',
      ai: false,
      paused: false,
    })
  }

  async function discardResumableTask(rec: TaskResumeRecord) {
    try {
      await api.taskClear(rec.projectId, { runId: rec.runId })
    } catch (e) {
      return notify(msg(e))
    }
    setResumableTask((cur) => (cur?.runId === rec.runId ? null : cur))
    notify('已放弃未完成任务')
  }

  async function resumeTask(rec: TaskResumeRecord) {
    if (locked || resumingRef.current) return
    if (rec.projectId !== p.id) return notify('未完成任务不属于当前项目')
    if (!keyReady) return notify('请先在设置中填写 DeepSeek API Key')
    if (!consent) return notify('请先在设置中开启「允许读屏」')
    resumingRef.current = true
    const isGlobal = rec.body.scope === 'global'
    try {
      await work('恢复任务', async (token) => {
        const expected = rec.body.target?.bundle
        const requiresSelection =
          isGlobal &&
          ((!expected && (rec.body.pending || rec.body.actionCount > 0)) ||
            (rec.body.pending?.kind === 'switch' && rec.body.pending.state !== 'dispatched'))
        if (requiresSelection && !targetRef.current) {
          setWinPop(true)
          throw Error('请选择上次操作的窗口，再继续核对')
        }
        let bound: Target | undefined
        if (expected || !isGlobal || requiresSelection) {
          const wins = await api.windows()
          if (token !== seq.current) return
          setChoices(wins)
          const matches = wins.filter(
            (w) => w.bundle === (requiresSelection ? targetRef.current?.bundle : expected),
          )
          const chosen = targetRef.current
          bound =
            matches.find((w) => chosen && chosen.id === w.id && chosen.pid === w.pid) ??
            (matches.length === 1 ? matches[0] : undefined)
          if (!bound || (!isGlobal && p.allowed !== bound.bundle)) {
            setWinPop(true)
            throw Error('请先选择并授权原目标窗口后再继续任务')
          }
        }
        const skill = p.skills.find((s) => s.id === rec.body.skillId && s.approved)
        const reference =
          skill && rec.body.skillVersion && (await skillVersion(skill)) === rec.body.skillVersion
            ? skill
            : undefined
        if (token !== seq.current) return
        if (rec.body.skillId && !reference) notify('原技能已变更，按当前界面重新规划')
        connectingRun.current = rec.runId
        const claimed = await api.taskClaim(p.id, rec.runId, rec.revision)
        if (token !== seq.current) return
        const b = claimed.body
        setConnected(false)
        await api.desktop(isGlobal ? 'connect_global' : 'connect', p.id, bound)
        if (token !== seq.current) return
        setGlobalMode(isGlobal)
        setTarget(bound)
        setConnected(true)
        const arm = await api.liveControl<{ ticket: number; registered: boolean }>(
          'arm',
          undefined,
          liveKey,
          { project: p.id, runId: claimed.runId },
        )
        if (token !== seq.current) {
          void api.liveControl('disarm', arm.ticket)
          return
        }
        setResumableTask(null)
        connectingRun.current = undefined
        selectThread(b.threadId)
        revisionsRef.current = b.revisions ?? []
        setRevisionCount(revisionsRef.current.length)
        runMeta.current = { task: b.task, steps: [], active: true, failures: 0 }
        setActiveRun(true)
        setMiniDismissed(false)
        live.current = {
          attempts: [],
          ticket: arm.ticket,
          continuous: false,
          feedback: feedback(),
          runId: claimed.runId,
          turnId: b.turnId,
          revision: claimed.revision,
          scope: b.scope,
          actionCount: b.actionCount,
          waits: b.waitCount,
          checkpoint: b.checkpoint,
          previousKinds: b.recentKinds,
          progress: b.stages.length
            ? { stages: b.stages, current: b.currentStage, checkpoint: b.checkpoint }
            : undefined,
          pending: b.pending,
          verifyOnly: b.verifyOnly || claimed.status === 'needs_verify',
          firstActionRequiresConfirm: true,
          resumed: true,
          skillId: b.skillId,
          skillVersion: b.skillVersion,
          reference,
          redacted: b.redacted,
          lastFailure: b.lastReason,
        }
        setArmed(arm.registered ? 'key' : 'button')
        const shot = await observe(token, bound, isGlobal)
        await think(token, b.task, [], shot, false, b.checkpoint)
      })
    } finally {
      resumingRef.current = false
      connectingRun.current = undefined
      if (!live.current && wsRef.current.current === p.id) {
        const latest = await api.taskLoad(p.id).catch(() => undefined)
        if (latest !== undefined && !live.current && wsRef.current.current === p.id)
          setResumableTask(latest && !['completed', 'failed'].includes(latest.status) ? latest : null)
      }
    }
  }

  function approve(continuous = false) {
    if (!job || job.paused || (!globalMode && !target) || busy) return
    const currentJob = job
    if (live.current) {
      live.current.continuous = continuous || autoRun
      live.current.uncertain = false
      live.current.firstActionRequiresConfirm = false
    }
    void work('执行操作', async (token) => {
      await dispatchStep(token, currentJob, continuous || autoRun)
    })
  }

  async function scanButtons() {
    if (api.windowsHost || !connected || !target) return []
    try {
      return await api.desktop<ButtonHint[]>('buttons', p.id, target)
    } catch {
      return []
    }
  }

  // Bind a pre-action snapshot to a single event, never to the whole recording.
  function receiveEvents(rawRows: RawRecordedEvent[]) {
    const prev = snapshot.current
    const rows = prev.rows?.slice() ?? []
    if (rows.length === rawRows.length) return false
    const first = rows.length
    for (let i = first; i < rawRows.length; i++) {
      const event = { ...rawRows[i] }
      if (
        !event.button &&
        i === first &&
        event.kind === 'click' &&
        prev.buttons.length &&
        (prev.time === undefined || performance.now() - prev.time < 1800)
      ) {
        const match = cleanRecording([{ ...event, window: undefined }], prev.buttons).steps[0]?.target
        if (match?.name && match.bounds) event.button = { name: match.name, rect: match.bounds }
      }
      rows.push(event)
    }
    snapshot.current = { after: rows.length, buttons: [], rows }
    const cleaned = cleanRecording(rows, [], api.appLabel)
    applyDemo(cleaned)
    return true
  }

  function applyDemo(cleaned: CleanedRecording) {
    const kept = cleaned.steps.filter((item) => !item.disabled && item.status !== 'folded')
    const nextHints: Record<number, { name: string; use: boolean }> = {}
    kept.forEach((s, i) => {
      if (s.step.kind === 'click' && s.target?.name && !api.windowsHost) {
        const source = cleaned.rawEvents[s.rawIndices?.[0] ?? -1]
        const prior = hints[demoItems.findIndex((row) => row.id === s.id)]
        nextHints[i] = { name: s.target.name, use: prior?.use ?? !!source?.window }
      }
    })
    setHints(nextHints)
    setCleanedDemo({
      ...cleaned,
      keptCount: kept.length,
      foldedCount: cleaned.steps.filter((x) => x.status === 'folded').length,
    })
    setDemo(kept.map((s) => s.step))
  }

  function toggleRecord() {
    if (!globalMode && (!target || !allowed)) {
      setWinPop(true)
      notify('请先在左上角选择并授权目标窗口')
      return
    }
    const recTarget = globalMode ? undefined : target
    if (!recording) setMiniDismissed(false)
    void work(recording ? '结束示范' : '开始示范', async (id) => {
      if (!recording) {
        const buttons = globalMode ? [] : await scanButtons()
        if (seq.current !== id) return
        snapshot.current = { after: 0, buttons, time: performance.now() }
        setDemo([])
        setHints({})
        setCleanedDemo(undefined)
        setShowRawDemo(false)
        setAdding(false)
      }
      const events = await api.record(p.id, recTarget, recording ? 'stop' : 'start')
      if (seq.current !== id) return
      receiveEvents(events)
      if (recording && !events.length) notify('没有录到操作，可手动补充步骤')
      if (recording) snapshot.current = { after: 0, buttons: [] }
      setRecording(!recording)
    })
  }

  useEffect(() => {
    if (!recording || (!globalMode && !target) || busy) return
    let active = true
    const token = seq.current
    let timer = 0
    let atLimitSince = 0
    async function poll() {
      try {
        const rows = await api.record(p.id, globalMode ? undefined : target!, 'poll')
        if (!active || token !== seq.current) return
        const changed = receiveEvents(rows)
        const nonUp = rows.filter((r) => r.kind !== 'up').length
        if (nonUp >= MAX_SKILL_STEPS && !atLimitSince) atLimitSince = performance.now()
        if (
          (nonUp >= MAX_SKILL_STEPS &&
            (rows.at(-1)?.kind !== 'click' || performance.now() - atLimitSince >= 2000)) ||
          rows.length >= 2 * MAX_SKILL_STEPS
        ) {
          const finalRows = await api.record(p.id, globalMode ? undefined : target!, 'stop')
          if (!active || token !== seq.current) return
          receiveEvents(finalRows)
          setRecording(false)
          snapshot.current = { after: 0, buttons: [] }
          notify('已达到单次录制上限，自动停止')
          return
        }
        if (changed && connected && !globalMode) {
          const buttons = await scanButtons()
          if (!active || token !== seq.current) return
          snapshot.current = { ...snapshot.current, buttons, time: performance.now() }
        }
        timer = window.setTimeout(poll, 350)
      } catch (e) {
        if (active && token === seq.current) {
          callbacks.current.stop()
          notify(msg(e))
        }
      }
    }
    timer = window.setTimeout(poll, 350)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [recording, busy, target, globalMode, p.id, connected])

  function restoreFoldedStep(stepId: string) {
    if (!cleanedDemo) return
    const nextSteps = cleanedDemo.steps.map((s) =>
      s.id === stepId ? { ...s, disabled: false, status: 'kept' as const } : s,
    )
    applyDemo({ ...cleanedDemo, steps: nextSteps })
  }

  function removeDemoStep(index: number) {
    const item = demoItems[index]
    if (cleanedDemo && item) {
      applyDemo({ ...cleanedDemo, steps: cleanedDemo.steps.filter((s) => s !== item) })
    } else setDemo(demo.filter((_, i) => i !== index))
  }

  function finish() {
    if (!canRecord) return
    try {
      const chosen = demo.map((s, i) =>
        s.kind === 'click' && hints[i]?.use ? { kind: 'button', name: hints[i].name } : s,
      )
      if (cleanedDemo?.steps.some((item) => item.target?.role === 'drag'))
        throw Error('录制包含拖动或未完成的按压，请先检查并移除该操作')
      const validSteps = validate(chosen, true)
      const activeSemantic: SemanticStep[] = validSteps.map((step, i) => {
        const matched = demoItems[i]
        const locator =
          step.kind === 'click' && hints[i] && !hints[i].use
            ? { fallbackPoint: matched?.target?.fallbackPoint }
            : matched?.target
        return {
          id: matched?.id || `step-${i + 1}`,
          intent:
            matched?.reason && step.kind === 'click' && matched.intent.startsWith('双击')
              ? matched.intent
              : describeSemanticStep(step, locator, api.appLabel),
          step,
          target: locator,
          confidence:
            step.kind === 'button' || step.kind === 'switch' ? 'high' : (matched?.confidence ?? 'medium'),
          status: matched?.status === 'suspect' ? 'suspect' : 'kept',
          reason: matched?.reason,
        }
      })

      if (fuseTarget) {
        if (!globalMode && fuseTarget.bundle !== '*' && fuseTarget.bundle !== target?.bundle)
          throw Error('目标应用不同，请另存为新技能')
        const { skill: updated, summary } = fuseDemoIntoSkill(
          fuseTarget,
          validSteps,
          activeSemantic,
          api.appLabel,
        )
        const noteText = summary.parameterized.length
          ? `已融合示范并生成参数 ${summary.parameterized.join('、')}，请审核启用`
          : `已融合示范（第 ${summary.versionCount} 版），请审核启用`
        // Do not overwrite the approved version until the editor is explicitly saved.
        setDraft(updated)
        clearDemo()
        setPage(2)
        notify(noteText)
        return
      }

      const firstApp = activeSemantic.find((s) => s.step.kind === 'switch')?.target?.appName ?? target?.name
      const action = activeSemantic.find((s) => s.step.kind === 'button')?.intent
      const title = ([firstApp, action].filter(Boolean).join(' · ') || '操作示范').slice(0, 80)
      const bundle = globalMode ? '*' : target!.bundle
      const skill = newSkill(title, validSteps, bundle, note, activeSemantic)
      patch({ skills: [skill, ...p.skills] }, '示范教学', '已生成 ' + validSteps.length + ' 步草稿')
      setDraft(skill)
      clearDemo()
      setPage(2)
    } catch (e) {
      notify(msg(e))
    }
  }

  const contextPreview =
    showContext && cloud && connected && target
      ? context(p, task, target, [], selectedSkill, { globalMode })
      : undefined

  const takeoverButton = armed && (
    <button
      title={
        teaching
          ? '继续执行'
          : armed === 'key'
            ? '按住 ' + liveKey + ' 临时接管，点击保持接管'
            : '点击保持接管'
      }
      className={teaching ? 'takeover active' : 'takeover'}
      disabled={teaching === 'waiting'}
      onClick={() => {
        if (teaching) live.current?.release?.()
        else void api.liveControl('press', live.current?.ticket).catch((e) => notify(msg(e)))
      }}
    >
      {teaching ? '继续执行' : '接管'}
      {!teaching && armed === 'key' && <kbd>{liveKey}</kbd>}
    </button>
  )

  function hudKey(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      if (!e.repeat) e.currentTarget.form?.requestSubmit()
    }
  }

  if (shouldCompact) {
    const stepNo = job ? (live.current?.actionCount ?? job.history.length) + 1 : 1
    const stageLabel = activeStageLabel(live.current?.progress)
    const targetName = target?.name || (globalMode ? '自动模式' : 'TeachDesk')
    const canSupplement =
      !!live.current && !live.current.input && runMeta.current.active && !recording && !teaching
    return (
      <div className="mini-shell">
        <header className={'mini-bar' + (isMacNative ? ' mac' : '')} data-tauri-drag-region>
          <span
            className={
              'mini-dot ' +
              (teaching ? 'teaching' : supplementOpen ? 'wait' : recording ? 'rec' : busy ? 'live' : 'wait')
            }
          />
          {target?.icon && <img className="app-icon" src={target.icon} alt="" />}
          <span className="mini-title" data-tauri-drag-region>
            {targetName}
          </span>
          {revisionCount > 0 && <span className="mini-badge">已补充 {revisionCount}</span>}
          <MiniTimer active={busy || recording} resetKey={waiting + (recording ? 'r' : '')} />
          <button
            className="flat icon"
            disabled={supplementOpen}
            title="展开主窗口"
            aria-label="展开主窗口"
            onClick={() => {
              setHudQuick(false)
              setMiniDismissed(true)
            }}
          >
            <Maximize2 />
          </button>
        </header>

        <div className="mini-body">
          {hudQuick && !canMini ? (
            <>
              {(message || done) && (
                <div role="status" className="mini-sub" title={message || done}>
                  {message || done}
                </div>
              )}
              <form
                className="mini-input-row"
                onSubmit={(e) => {
                  e.preventDefault()
                  if (task.trim() || selectedSkill) {
                    setMessage('')
                    start()
                  }
                }}
              >
                {availableSkills.length > 0 && (
                  <select
                    aria-label="悬浮技能"
                    value={selectedSkill?.id ?? ''}
                    onChange={(e) => chooseSkill(e.target.value)}
                  >
                    <option value="">技能</option>
                    {availableSkills.map((s) => (
                      <option value={s.id} key={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                )}
                <textarea
                  ref={hudInputRef}
                  aria-label="悬浮任务输入"
                  rows={1}
                  maxLength={1500}
                  placeholder={selectedSkill ? '直接运行或补充要求' : done ? '继续下一步…' : '想让我做什么？'}
                  value={task}
                  onChange={(e) => setTask(e.target.value)}
                  onKeyDown={hudKey}
                />
                <button
                  className="primary send"
                  type="submit"
                  aria-label="发送任务"
                  disabled={!task.trim() && !selectedSkill}
                >
                  <ArrowUp />
                </button>
              </form>
            </>
          ) : supplementOpen ? (
            <>
              <div className="mini-status">
                <span>已暂停</span>
              </div>
              <form
                className="mini-input-row"
                onSubmit={(e) => {
                  e.preventDefault()
                  if (supplementText.trim()) resumeAfterSupplement(supplementText)
                }}
              >
                <textarea
                  ref={supplementInputRef}
                  rows={1}
                  aria-label="实时补充要求"
                  maxLength={500}
                  placeholder="补充要求…"
                  value={supplementText}
                  onChange={(e) => setSupplementText(e.target.value)}
                  onKeyDown={hudKey}
                />
                <button className="primary" type="submit" disabled={!supplementText.trim()}>
                  应用
                </button>
              </form>
              <div className="mini-actions">
                <button className="stop" onClick={cancel}>
                  停止
                </button>
                <button onClick={() => void resumeAfterSupplement()}>取消并继续</button>
              </div>
            </>
          ) : recording ? (
            <>
              <div className="mini-status">
                <span>正在录制 · 已录 {demo.length} 步</span>
              </div>
              <div className="mini-sub">
                {demo.length > 0
                  ? '最新：' + describe(demo[demo.length - 1], true)
                  : '请切到目标应用直接操作…'}
              </div>
              <div className="mini-actions">
                <button className="stop" onClick={cancel}>
                  取消
                </button>
                <button className="primary" disabled={busy} onClick={toggleRecord}>
                  <CircleStop />
                  结束录制
                </button>
              </div>
            </>
          ) : teaching ? (
            <>
              <div className="mini-status">{teaching === 'waiting' ? '正在交接…' : waiting}</div>
              <div className="mini-sub">
                {teaching === 'held' ? '松开 ' + liveKey + ' 继续' : runMeta.current.task}
              </div>
              {teaching === 'latched' && (
                <input
                  aria-label="接管说明"
                  maxLength={140}
                  placeholder="补充说明（可选），如：以后优先点这里"
                  value={takeoverNote}
                  onChange={(e) => {
                    setTakeoverNote(e.target.value)
                    takeoverNoteRef.current = e.target.value
                  }}
                />
              )}
              <div className="mini-actions">
                <button className="stop" onClick={cancel}>
                  停止
                </button>
                {takeoverButton}
              </div>
            </>
          ) : busy ? (
            <>
              <div className="mini-status">
                <Loader2 className="spin" />
                <span>{waiting || '正在执行'}…</span>
              </div>
              <div className="mini-sub">
                {(stageLabel ? `${stageLabel} · ` : '') +
                  (job
                    ? `第 ${stepNo} 步 · ${job.steps[0].kind === 'type' ? '输入文字' : describeSemanticStep(job.steps[0], undefined, api.appLabel)}`
                    : task || runMeta.current.task || '准备执行任务')}
              </div>
              <div className="mini-actions">
                <button className="stop" onClick={cancel}>
                  <CircleStop />
                  停止 <kbd>{status.shortcuts ? (api.windowsHost ? 'Ctrl ⇧ K' : '⇧⌘K') : 'Esc'}</kbd>
                </button>
                {canSupplement && (
                  <button title="暂停并补充要求" onClick={() => void openSupplement()}>
                    <MessageSquarePlus />
                    补充
                  </button>
                )}
                {takeoverButton}
              </div>
            </>
          ) : job ? (
            <>
              <div className="mini-status">
                <span>
                  {job.paused ? '已暂停' : `第 ${stepNo} 步`} ·{' '}
                  {job.steps[0].kind === 'type'
                    ? '输入文字'
                    : describeSemanticStep(job.steps[0], undefined, api.appLabel)}
                </span>
              </div>
              <div className="mini-sub">{job.reason}</div>
              <div className="mini-actions">
                <button className="stop" onClick={cancel}>
                  停止
                </button>
                {canSupplement && (
                  <button title="暂停并补充要求" onClick={() => void openSupplement()}>
                    <MessageSquarePlus />
                    补充
                  </button>
                )}
                {takeoverButton}
                <button onClick={() => setJob({ ...job, paused: !job.paused })}>
                  {job.paused ? '继续' : '暂停'}
                </button>
                {!autoRun && (
                  <button disabled={job.paused} onClick={() => approve(true)}>
                    <Zap />
                    连续
                  </button>
                )}
                <button className="primary" disabled={job.paused} onClick={() => approve(false)}>
                  确认
                </button>
              </div>
            </>
          ) : null}
        </div>
      </div>
    )
  }

  return (
    <div className="canvas">
      <input
        type="file"
        hidden
        ref={projectInput}
        accept=".yaml,.yml"
        onChange={(e) => {
          void readFile(e.target.files?.[0])
          e.target.value = ''
        }}
      />

      {/* Minimal borderless top bar */}
      <header className={'topbar' + (isMacNative ? ' mac' : '')} data-tauri-drag-region>
        <button
          className="flat icon menu-btn"
          title="展开侧边栏"
          aria-label="展开侧边栏"
          onClick={() => setDrawer(true)}
        >
          <PanelLeft />
        </button>

        <div className="target-wrap" ref={winWrap}>
          <button
            className="target-trigger"
            disabled={frozen}
            onClick={() => {
              if (!winPop) void refresh()
              setWinPop((v) => !v)
            }}
          >
            <span className={'dot ' + (connected ? 'on' : '')} />
            {target?.icon ? (
              <img className="app-icon" src={target.icon} alt="" />
            ) : globalMode ? (
              <Globe />
            ) : null}
            <span>
              {globalMode
                ? target
                  ? '自动 · ' + target.name
                  : '自动模式'
                : target
                  ? target.name
                  : '选择窗口'}
            </span>
            <ChevronDown />
          </button>

          {winPop && (
            <div className="popover">
              <button className={'pop-item ' + (globalMode ? 'active' : '')} onClick={selectGlobalMode}>
                <Globe />
                <span>自动模式（跨应用）</span>
                {globalMode && <Check />}
              </button>
              <div className="pop-sep" />
              <div className="popover-head">
                <span>指定窗口</span>
                <button
                  className="flat icon"
                  title="刷新窗口"
                  onClick={() => {
                    void refresh()
                  }}
                >
                  <RefreshCw />
                </button>
              </div>
              <div className="popover-list">
                {!choices.length && (
                  <div className="pop-empty">{api.native ? '暂无可用窗口' : '仅桌面端可用'}</div>
                )}
                {choices.map((w) => (
                  <button
                    key={w.id}
                    className={'pop-item ' + (!globalMode && target?.id === w.id ? 'active' : '')}
                    onClick={() => pickWindow(w)}
                  >
                    {w.icon && <img className="app-icon" src={w.icon} alt="" />}
                    <span>
                      {w.name}
                      {choices.filter((o) => o.pid === w.pid).length > 1 ? ` · ${w.width}×${w.height}` : ''}
                    </span>
                    {!globalMode && target?.id === w.id && <Check />}
                  </button>
                ))}
              </div>
              {globalMode ? (
                <>
                  <div className="pop-sep" />
                  <div className="pop-actions">
                    <button className={(connected ? '' : 'primary ') + 'grow'} onClick={connectGlobal}>
                      {connected ? '断开全局连接' : '连接全局模式'}
                    </button>
                  </div>
                </>
              ) : (
                target && (
                  <>
                    <div className="pop-sep" />
                    <div className="pop-actions">
                      {!allowed ? (
                        <button className="primary grow" onClick={() => grantWindow(target)}>
                          {p.allowed ? '更换授权应用' : '授权此应用'}
                        </button>
                      ) : (
                        <>
                          <button
                            className="flat icon"
                            title="切到前台"
                            onClick={() => {
                              setWinPop(false)
                              void work('请求切换应用', async (token) => {
                                await api.activate(p.id, target)
                                if (token === seq.current) patch({}, '已验证前台应用', target.name)
                              })
                            }}
                          >
                            <ArrowUpRight />
                          </button>
                          <button
                            className={(connected ? '' : 'primary ') + 'grow'}
                            onClick={() => connectWindow(target)}
                          >
                            {connected ? '断开连接' : '连接窗口'}
                          </button>
                        </>
                      )}
                    </div>
                  </>
                )
              )}
            </div>
          )}
        </div>

        {inProject && (
          <button
            className="micro-chip"
            disabled={frozen}
            title="退出当前项目，回到通用模式"
            onClick={() => switchProject(globalSpace.id)}
          >
            <Folder />
            {p.name}
            <X />
          </button>
        )}

        <div className="grow" />

        {locked && (
          <>
            {api.native && canMini && (
              <button
                className="flat icon"
                title="切换为置顶小窗"
                aria-label="切换为置顶小窗"
                onClick={() => setMiniDismissed(false)}
              >
                <Minimize2 />
              </button>
            )}
            {live.current && runMeta.current.active && !recording && !teaching && (
              <button title="暂停并补充要求" onClick={() => void openSupplement()}>
                <MessageSquarePlus />
                补充
              </button>
            )}
            {takeoverButton}
            <button className="stop" onClick={cancel} title="停止">
              <CircleStop />
              停止 <kbd>{status.shortcuts ? (api.windowsHost ? 'Ctrl ⇧ K' : '⇧⌘K') : 'Esc'}</kbd>
            </button>
          </>
        )}
      </header>

      <main key={page}>
        {page === 0 && activeThread ? (
          <div className="chat-layout">
            <div className="chat-scroll">
              <div className="chat-inner">
                {activeThread.turns.map((turn) => (
                  <div key={turn.id} className="turn">
                    <div className="turn-user">{turn.task}</div>
                    {turn.revisions?.map((revision, i) => (
                      <div className="turn-user" key={i}>
                        {revision}
                      </div>
                    ))}
                    <div className="turn-reply">
                      <div className={'turn-summary ' + turn.status}>
                        {turn.status === 'done' ? (
                          <CheckCircle2 />
                        ) : turn.status === 'stopped' ? (
                          <CircleStop />
                        ) : (
                          <AlertCircle />
                        )}
                        <span>{turn.summary}</span>
                        {!locked && p.learning && pendingLearning?.turnId === turn.id && (
                          <button
                            className="flat"
                            onClick={() => {
                              patch(settle(p, pendingLearning.feedback, true))
                              setPendingLearning(undefined)
                            }}
                          >
                            确认结果并记住
                          </button>
                        )}
                      </div>
                      {(turn.actionCount ?? turn.steps.length) > 0 && (
                        <details className="turn-steps">
                          <summary>
                            已执行 {turn.actionCount ?? turn.steps.length} 步
                            {turn.app ? ' · ' + turn.app : ''}
                          </summary>
                          <div className="turn-steps-list">
                            {(turn.actionCount ?? 0) > turn.steps.length && (
                              <div>恢复前已计入 {(turn.actionCount ?? 0) - turn.steps.length} 步</div>
                            )}
                            {turn.steps.map((s, idx) => (
                              <div key={idx} className="line">
                                <b>{idx + 1 + (turn.actionCount ?? turn.steps.length) - turn.steps.length}</b>
                                <span>{describe(s)}</span>
                              </div>
                            ))}
                          </div>
                        </details>
                      )}
                    </div>
                  </div>
                ))}

                {(job || (busy && activeRun)) && (
                  <div className="turn">
                    {runMeta.current.task && <div className="turn-user">{runMeta.current.task}</div>}
                    {job && (
                      <section className="step-card">
                        <div className="row split">
                          <span className="step-meta">
                            {job.paused
                              ? '已暂停'
                              : `第 ${(live.current?.actionCount ?? job.history.length) + 1} 步 · ${target?.name || '全局模式'}`}
                          </span>
                        </div>
                        <strong>{describe(job.steps[0])}</strong>
                        {job.ai && <p>{job.reason}</p>}
                        <div className="row end">
                          <button disabled={busy} onClick={() => setJob({ ...job, paused: !job.paused })}>
                            {job.paused ? <Play /> : <Pause />}
                            {job.paused ? '继续' : '暂停'}
                          </button>
                          {!autoRun && (
                            <button
                              disabled={busy || job.paused}
                              title="执行本步并连续完成后续步骤，适合菜单类操作"
                              onClick={() => approve(true)}
                            >
                              <Zap />
                              连续完成
                            </button>
                          )}
                          <button
                            className="primary"
                            disabled={busy || job.paused}
                            onClick={() => approve(false)}
                          >
                            确认执行
                          </button>
                        </div>
                      </section>
                    )}
                    {busy && <div className="status-pill">{waiting}…</div>}
                  </div>
                )}
                {!locked && !job && resumableTask && (
                  <div className="resume-bar" role="region" aria-label="未完成任务">
                    <div className="resume-info">
                      <strong>未完成任务</strong>
                      <span>{resumeSummaryText(resumableTask)}</span>
                    </div>
                    <button className="primary" onClick={() => void resumeTask(resumableTask)}>
                      继续任务
                    </button>
                    <button onClick={() => void discardResumableTask(resumableTask)}>放弃</button>
                  </div>
                )}
                <div ref={chatEnd} />
              </div>
            </div>

            <div className="chat-dock">
              <section className="composer-card">
                <textarea
                  aria-label="继续输入任务"
                  disabled={locked}
                  value={task}
                  maxLength={1500}
                  placeholder={
                    selectedSkill
                      ? `已选技能「${selectedSkill.name}」，直接发送即可运行，或输入补充要求…`
                      : cloud
                        ? '继续描述下一步操作…'
                        : '输入本地指令…'
                  }
                  onChange={(e) => setTask(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      start()
                    }
                  }}
                />
                <div className="composer-bar">
                  <div className="plus-wrap" ref={plusWrap}>
                    <button
                      type="button"
                      className="flat icon plus-btn"
                      title="更多选项"
                      aria-label="更多选项"
                      disabled={locked}
                      onClick={() => setPlusPop((v) => !v)}
                    >
                      <Plus />
                    </button>
                    {plusPop && (
                      <div className="popover up">
                        <button
                          className="pop-item"
                          onClick={() => {
                            setPlusPop(false)
                            changePage(1)
                          }}
                        >
                          <MousePointer2 />
                          <span>录制示范</span>
                        </button>
                        {cloud && (
                          <button
                            className={'pop-item ' + (autoRun ? 'active' : '')}
                            onClick={() => {
                              setAutoRun((v) => !v)
                              setPlusPop(false)
                            }}
                          >
                            <Zap />
                            <span>{autoRun ? '关闭连续执行' : '开启连续执行'}</span>
                          </button>
                        )}
                        {availableSkills.length > 0 && (
                          <>
                            <div className="pop-sep" />
                            <div className="popover-head">
                              <span>运行或引用技能</span>
                            </div>
                            {availableSkills.map((s) => (
                              <button
                                key={s.id}
                                className={'pop-item ' + (selectedSkill?.id === s.id ? 'active' : '')}
                                onClick={() => {
                                  chooseSkill(selectedSkill?.id === s.id ? '' : s.id)
                                  setPlusPop(false)
                                }}
                              >
                                <Layers />
                                <span>{s.name}</span>
                                {selectedSkill?.id === s.id && <Check />}
                              </button>
                            ))}
                          </>
                        )}
                      </div>
                    )}
                  </div>

                  {autoRun && cloud && (
                    <button
                      type="button"
                      className="micro-chip"
                      onClick={() => setAutoRun(false)}
                      title="点击关闭连续执行"
                    >
                      <Zap />
                      连续执行
                      <X />
                    </button>
                  )}

                  {selectedSkill && (
                    <button
                      type="button"
                      className="micro-chip"
                      onClick={() => chooseSkill('')}
                      title="移除选中技能"
                    >
                      <Layers />
                      {selectedSkill.name}
                      <X />
                    </button>
                  )}

                  <div className="grow" />

                  <div className="mode-wrap">
                    <select
                      aria-label="执行方式"
                      value={cloud ? 'ai' : 'local'}
                      disabled={locked}
                      onChange={(e) => {
                        setCloud(e.target.value === 'ai')
                        chooseSkill('')
                      }}
                    >
                      <option value="ai">Flash</option>
                      <option value="local">本地</option>
                    </select>
                    <ChevronDown />
                  </div>

                  <button
                    className="send primary"
                    title="继续执行"
                    disabled={
                      locked ||
                      (!task.trim() && !selectedSkill) ||
                      (!!task.trim() && (connected || globalMode) && cloud && (!consent || !keyReady))
                    }
                    onClick={() => start()}
                  >
                    <ArrowUp />
                  </button>
                </div>
              </section>
            </div>
          </div>
        ) : page === 0 ? (
          <div className="home">
            <div className="home-inner">
              <h1 className="hero">{job ? '确认操作' : '想做什么？'}</h1>

              {!locked && !job && resumableTask && (
                <div className="resume-bar" role="region" aria-label="未完成任务">
                  <div className="resume-info">
                    <strong>未完成任务</strong>
                    <span>{resumeSummaryText(resumableTask)}</span>
                  </div>
                  <button className="primary" onClick={() => void resumeTask(resumableTask)}>
                    继续任务
                  </button>
                  <button onClick={() => void discardResumableTask(resumableTask)}>放弃</button>
                </div>
              )}

              {!job && (
                <section className="composer-card">
                  <textarea
                    aria-label="输入任务"
                    disabled={locked}
                    value={task}
                    maxLength={1500}
                    placeholder={
                      selectedSkill
                        ? `已选技能「${selectedSkill.name}」，直接发送即可运行，或输入任务要求…`
                        : cloud
                          ? '描述操作…'
                          : '输入本地指令，如「向下滚动 3 行」…'
                    }
                    onChange={(e) => setTask(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                        e.preventDefault()
                        start()
                      }
                    }}
                  />
                  <div className="composer-bar">
                    <div className="plus-wrap" ref={plusWrap}>
                      <button
                        type="button"
                        className="flat icon plus-btn"
                        title="更多选项"
                        aria-label="更多选项"
                        disabled={locked}
                        onClick={() => setPlusPop((v) => !v)}
                      >
                        <Plus />
                      </button>

                      {plusPop && (
                        <div className="popover up">
                          <button
                            className="pop-item"
                            onClick={() => {
                              setPlusPop(false)
                              changePage(1)
                            }}
                          >
                            <MousePointer2 />
                            <span>录制示范</span>
                          </button>
                          {cloud && (
                            <button
                              className={'pop-item ' + (autoRun ? 'active' : '')}
                              onClick={() => {
                                setAutoRun((v) => !v)
                                setPlusPop(false)
                              }}
                            >
                              <Zap />
                              <span>{autoRun ? '关闭连续执行' : '开启连续执行'}</span>
                            </button>
                          )}
                          {connected && frame && (
                            <button
                              className={'pop-item ' + (showPreview ? 'active' : '')}
                              onClick={() => {
                                setShowPreview((v) => !v)
                                setPlusPop(false)
                              }}
                            >
                              <Eye />
                              <span>{showPreview ? '隐藏窗口预览' : '查看窗口预览'}</span>
                            </button>
                          )}
                          {cloud && connected && (
                            <button
                              className={'pop-item ' + (showContext ? 'active' : '')}
                              onClick={() => {
                                setShowContext((v) => !v)
                                setPlusPop(false)
                              }}
                            >
                              <FileText />
                              <span>{showContext ? '隐藏参考内容' : '查看参考内容'}</span>
                            </button>
                          )}
                          {availableSkills.length > 0 && (
                            <>
                              <div className="pop-sep" />
                              <div className="popover-head">
                                <span>运行或引用技能</span>
                              </div>
                              {availableSkills.map((s) => (
                                <button
                                  key={s.id}
                                  className={'pop-item ' + (selectedSkill?.id === s.id ? 'active' : '')}
                                  onClick={() => {
                                    chooseSkill(selectedSkill?.id === s.id ? '' : s.id)
                                    setPlusPop(false)
                                  }}
                                >
                                  <Layers />
                                  <span>{s.name}</span>
                                  {selectedSkill?.id === s.id && <Check />}
                                </button>
                              ))}
                            </>
                          )}
                        </div>
                      )}
                    </div>

                    {autoRun && cloud && (
                      <button
                        type="button"
                        className="micro-chip"
                        onClick={() => setAutoRun(false)}
                        title="点击关闭连续执行"
                      >
                        <Zap />
                        连续执行
                        <X />
                      </button>
                    )}

                    {selectedSkill && (
                      <button
                        type="button"
                        className="micro-chip"
                        onClick={() => chooseSkill('')}
                        title="移除选中技能"
                      >
                        <Layers />
                        {selectedSkill.name}
                        <X />
                      </button>
                    )}

                    <div className="grow" />

                    <div className="mode-wrap">
                      <select
                        aria-label="执行方式"
                        value={cloud ? 'ai' : 'local'}
                        disabled={locked}
                        onChange={(e) => {
                          setCloud(e.target.value === 'ai')
                          chooseSkill('')
                        }}
                      >
                        <option value="ai">Flash</option>
                        <option value="local">本地</option>
                      </select>
                      <ChevronDown />
                    </div>

                    <button
                      className="send primary"
                      title="开始任务"
                      disabled={
                        locked ||
                        (!task.trim() && !selectedSkill) ||
                        (!!task.trim() && (connected || globalMode) && cloud && (!consent || !keyReady))
                      }
                      onClick={() => start()}
                    >
                      <ArrowUp />
                    </button>
                  </div>
                </section>
              )}

              {api.native && !status.dsh && <p className="quiet-row">未检测到 DSH 运行环境</p>}

              {!job && cloud && !keyReady && !locked && (
                <div className="quiet-row">
                  <span>未配置 API Key</span>
                  <button className="quiet-link" onClick={() => changePage(3)}>
                    去设置
                  </button>
                </div>
              )}

              {job && (
                <section className="step-card">
                  <div className="row split">
                    <span className="step-meta">
                      {job.paused
                        ? '已暂停'
                        : `第 ${(live.current?.actionCount ?? job.history.length) + 1} 步 · ${target?.name || '全局模式'}`}
                    </span>
                  </div>
                  <strong>{describe(job.steps[0])}</strong>
                  {job.ai && <p>{job.reason}</p>}
                  <div className="row end">
                    <button disabled={busy} onClick={() => setJob({ ...job, paused: !job.paused })}>
                      {job.paused ? <Play /> : <Pause />}
                      {job.paused ? '继续' : '暂停'}
                    </button>
                    {!autoRun && (
                      <button
                        disabled={busy || job.paused}
                        title="执行本步并连续完成后续步骤，适合菜单类操作"
                        onClick={() => approve(true)}
                      >
                        <Zap />
                        连续完成
                      </button>
                    )}
                    <button className="primary" disabled={busy || job.paused} onClick={() => approve(false)}>
                      确认执行
                    </button>
                  </div>
                </section>
              )}

              {busy && <div className="status-pill">{waiting}…</div>}

              {done && (
                <div className="status-pill">
                  <CheckCircle2 />
                  <span>{done}</span>
                </div>
              )}

              {contextPreview && (
                <section className="box stack" style={{ width: '100%' }}>
                  <div className="row split">
                    <h3>参考内容</h3>
                    <button className="flat icon" onClick={() => setShowContext(false)}>
                      <X />
                    </button>
                  </div>
                  <p>{contextPreview.prompt || '未设置系统提示词'}</p>
                  {contextPreview.knowledge.length > 0 && <p>{contextPreview.knowledge.join('\n')}</p>}
                </section>
              )}

              {showPreview && connected && frame && frame.data && (
                <section className="box stack" style={{ width: '100%' }}>
                  <div className="row split">
                    <h3>{frame.mimeType === 'text/plain' ? '控件预览' : '窗口预览'}</h3>
                    <div className="row">
                      <button
                        className="flat"
                        disabled={locked}
                        onClick={() =>
                          work('观察窗口', async (token) => {
                            await observe(token, targetRef.current, globalMode, true)
                          })
                        }
                      >
                        <RefreshCw />
                        刷新
                      </button>
                      <button className="flat icon" onClick={() => setShowPreview(false)}>
                        <X />
                      </button>
                    </div>
                  </div>
                  {frame.mimeType === 'text/plain' ? (
                    <pre>{frame.data}</pre>
                  ) : (
                    <div
                      className="screen"
                      onClick={(e) => {
                        if (locked) return
                        const r = e.currentTarget.getBoundingClientRect()
                        const pos = point((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height)
                        setCloud(false)
                        setTask('点击 ' + pos.x + ',' + pos.y)
                      }}
                    >
                      <img src={'data:' + frame.mimeType + ';base64,' + frame.data} alt="窗口截图" />
                      {job && 'x' in job.steps[0] && (
                        <span
                          className="cross"
                          style={{ left: job.steps[0].x / 10 + '%', top: job.steps[0].y / 10 + '%' }}
                        />
                      )}
                    </div>
                  )}
                </section>
              )}
            </div>
          </div>
        ) : null}

        {page === 1 && (
          <div className="page-wrap">
            <div className="page-head">
              <h1>示范教学</h1>
              <div className="row">
                {canRecord && !recording && demo.length < MAX_SKILL_STEPS && (
                  <button className="flat" disabled={busy} onClick={() => setAdding(!adding)}>
                    {adding ? '收起' : '手动添加'}
                  </button>
                )}
                {(recording || !demo.length) && (
                  <button
                    className="primary"
                    disabled={busy || (!!demo.length && !recording)}
                    onClick={toggleRecord}
                  >
                    {recording ? <CircleStop /> : <CircleDot />}
                    {recording ? '结束录制' : '开始录制'}
                  </button>
                )}
              </div>
            </div>

            {fuseTarget && (
              <div className="status-pill">
                <span>正在为「{fuseTarget.name}」补充示范（保留修改记录）</span>
                <button className="flat icon" title="取消融合" onClick={() => setFuseTarget(undefined)}>
                  <X />
                </button>
              </div>
            )}

            <section className="box stack">
              <h3>
                {recording
                  ? `正在记录 · ${globalMode ? '全局自动模式' : target?.name} · ${demo.length} 步`
                  : demo.length
                    ? `已整理 ${demo.length} 步` +
                      (cleanedDemo && (cleanedDemo.mergedCount > 0 || cleanedDemo.foldedCount > 0)
                        ? `（合并 ${cleanedDemo.mergedCount} 项，折叠 ${cleanedDemo.foldedCount} 项）`
                        : '')
                    : globalMode
                      ? '点击上方「开始录制」，直接切到任意应用演示操作'
                      : '点击上方「开始录制」并在目标窗口中演示操作'}
              </h3>
              {!recording && adding && (
                <div className="row">
                  <StepFields s={stroke} change={setStroke} />
                  <button
                    disabled={busy || !canRecord || demo.length >= MAX_SKILL_STEPS}
                    onClick={() => {
                      try {
                        const step = validate([stroke], true)[0]
                        const row: SemanticStep = {
                          id: uid(),
                          intent: describeSemanticStep(step, undefined, api.appLabel),
                          step,
                        }
                        if (cleanedDemo) applyDemo({ ...cleanedDemo, steps: [...cleanedDemo.steps, row] })
                        else setDemo(validate([...demo, step], true))
                        setAdding(false)
                      } catch (e) {
                        notify(msg(e))
                      }
                    }}
                  >
                    <Plus />
                    补充一步
                  </button>
                </div>
              )}
              {demo.map((step, i) => (
                <div key={i} className="line taught">
                  <b>{i + 1}</b>
                  <span title={describe(step)}>
                    {demoItems[i]?.intent ?? describeSemanticStep(step, undefined, api.appLabel)}
                  </span>
                  {!recording && (
                    <button className="flat icon" title="移除步骤" onClick={() => removeDemoStep(i)}>
                      <X />
                    </button>
                  )}
                  {step.kind === 'click' && hints[i] && (
                    <label className="inline hintChoice">
                      <input
                        type="checkbox"
                        checked={hints[i].use}
                        disabled={recording || busy}
                        onChange={(e) => setHints({ ...hints, [i]: { ...hints[i], use: e.target.checked } })}
                      />
                      按名称定位「{hints[i].name}」
                    </label>
                  )}
                </div>
              ))}
              {!recording && cleanedDemo && (
                <>
                  {cleanedDemo.steps
                    .filter((s) => s.target?.role === 'drag')
                    .map((s) => (
                      <div key={s.id} className="line">
                        <span>{s.intent}</span>
                        <button
                          onClick={() =>
                            applyDemo({
                              ...cleanedDemo,
                              steps: cleanedDemo.steps.filter((item) => item !== s),
                            })
                          }
                        >
                          移除操作
                        </button>
                      </div>
                    ))}
                  {cleanedDemo.rawCount > 0 && (
                    <button className="quiet-link" onClick={() => setShowRawDemo((v) => !v)}>
                      {showRawDemo ? '收起原始操作' : '查看原始操作 · ' + cleanedDemo.rawCount}
                    </button>
                  )}
                  {showRawDemo && (
                    <div className="stack">
                      {cleanedDemo.rawEvents.map(
                        (row, i) =>
                          row.kind !== 'up' && (
                            <div className="line step-muted" key={i}>
                              {row.kind === 'switch'
                                ? '切换到 ' + (row.name || row.app)
                                : (row.kind === 'scroll' ? '滚动 ' + row.delta : '点击') +
                                  ' (' +
                                  row.x +
                                  ', ' +
                                  row.y +
                                  ')'}
                            </div>
                          ),
                      )}
                      {cleanedDemo.steps
                        .filter((s) => s.status === 'folded')
                        .map((s) => (
                          <div key={s.id} className="line">
                            <span>
                              {s.intent} · {s.reason}
                            </span>
                            <button onClick={() => restoreFoldedStep(s.id)}>
                              <RotateCcw />
                              恢复
                            </button>
                          </div>
                        ))}
                    </div>
                  )}
                </>
              )}
              {demo.length > 0 && !recording && (
                <>
                  <input
                    value={note}
                    maxLength={500}
                    placeholder="操作说明（可选）"
                    onChange={(e) => annotate(e.target.value)}
                  />
                  <div className="row end">
                    <button onClick={clearDemo}>清空</button>
                    <button
                      onClick={() => {
                        removeDemoStep(demo.length - 1)
                      }}
                    >
                      撤销一步
                    </button>
                    <button className="primary" onClick={finish}>
                      {fuseTarget ? '融合到技能' : '生成技能草稿'}
                    </button>
                  </div>
                </>
              )}
            </section>
          </div>
        )}

        {page === 2 && (
          <div className="page-wrap">
            <div className="page-head">
              <h1>{experienceTab ? '经验' : '技能'}</h1>
              {!draft && (p.learning || !!p.experiences?.length) && (
                <div className="segmented">
                  <button className={!experienceTab ? 'active' : ''} onClick={() => setExperienceTab(false)}>
                    技能
                  </button>
                  <button className={experienceTab ? 'active' : ''} onClick={() => setExperienceTab(true)}>
                    经验
                  </button>
                </div>
              )}
            </div>
            {experienceTab ? (
              <Experiences
                project={p}
                patch={patch}
                convert={(s) => {
                  setExperienceTab(false)
                  setDraft(s)
                }}
              />
            ) : (
              <Studio
                {...{ draft, setDraft, notify }}
                skills={p.skills}
                teach={(targetSkill) => {
                  setFuseTarget(targetSkill)
                  changePage(1)
                }}
                bundle={globalMode ? '*' : p.allowed}
                run={(s, steps) => runSkillUnified(s, steps)}
                save={(s) => {
                  patch(
                    { skills: [s, ...p.skills.filter((x) => x.id !== s.id)] },
                    s.name,
                    s.approved ? '技能已审核启用' : '已保存草稿',
                  )
                  setDraft(undefined)
                }}
                remove={(id) => {
                  const targetSkill = p.skills.find((x) => x.id === id)
                  patch({ skills: p.skills.filter((x) => x.id !== id) }, '删除技能', targetSkill?.name || '')
                  notify('已删除技能')
                }}
              />
            )}
          </div>
        )}

        {page === 3 && (
          <div className="page-wrap">
            <div className="page-head">
              <h1>设置</h1>
              {api.native && status.dsh && (
                <button
                  className="flat"
                  onClick={() =>
                    work('检查权限', async (token) => {
                      const result = await api.desktop<Permissions>('check', p.id)
                      if (token === seq.current) setPerms(result)
                    })
                  }
                >
                  <ShieldCheck />
                  检查权限
                </button>
              )}
            </div>

            {perms && (
              <section className="box stack">
                <div className="row split">
                  <div className="row">
                    <span>
                      {api.windowsHost ? '窗口控制' : '辅助功能'} {perms.accessibility ? '已开启' : '未授权'}
                    </span>
                    <span>
                      {api.windowsHost ? '窗口截图' : '屏幕录制'}{' '}
                      {perms.screenRecording ? '已开启' : '未授权'}
                    </span>
                  </div>
                  {!api.windowsHost && (
                    <button
                      className="flat"
                      onClick={() =>
                        api
                          .revealHelper()
                          .then(() =>
                            notify(
                              '已打开 Finder 和屏幕录制设置：直接把 DSH Computer Use.app 拖进权限列表即可',
                            ),
                          )
                          .catch((e) => notify(msg(e)))
                      }
                    >
                      定位授权程序
                      <ArrowUpRight />
                    </button>
                  )}
                </div>
                {!api.windowsHost && !perms.screenRecording && (
                  <p>
                    macOS 选文件弹窗默认隐藏 .teachdesk 目录：点击「定位授权程序」后，直接把 Finder 里选中的
                    DSH Computer Use.app 拖进「屏幕录制」列表（或在点 + 后按 ⇧⌘. 显示隐藏目录）。
                  </p>
                )}
              </section>
            )}

            <section className="box stack">
              <div className="row split">
                <h3>外观主题</h3>
                <div className="segmented" role="radiogroup" aria-label="外观主题">
                  <button
                    type="button"
                    className={theme === 'system' ? 'active' : ''}
                    onClick={() => setTheme('system')}
                  >
                    <Monitor />
                    跟随系统
                  </button>
                  <button
                    type="button"
                    className={theme === 'light' ? 'active' : ''}
                    onClick={() => setTheme('light')}
                  >
                    <Sun />
                    浅色
                  </button>
                  <button
                    type="button"
                    className={theme === 'dark' ? 'active' : ''}
                    onClick={() => setTheme('dark')}
                  >
                    <Moon />
                    暗色
                  </button>
                </div>
              </div>
              <label className="inline">
                <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
                <span>允许 DeepSeek Flash 读取当前窗口截图、控件文本与任务信息</span>
              </label>
            </section>

            <section className="box stack">
              <div className="row split">
                <label htmlFor="live-key">按住接管</label>
                <select
                  id="live-key"
                  value={liveKey}
                  onChange={(e) => {
                    localStorage.setItem('teachdesk.liveKey', e.target.value)
                    setLiveKey(e.target.value)
                  }}
                >
                  {['F7', 'F8', 'F9'].map((key) => (
                    <option key={key}>{key}</option>
                  ))}
                </select>
              </div>
              <label className="inline">
                <input
                  type="checkbox"
                  checked={!!p.learning}
                  onChange={(e) => patch({ learning: e.target.checked })}
                />
                <span>在当前项目中记住我的纠正</span>
              </label>
            </section>
            <ModelSettings
              ready={keyReady}
              update={(v) => {
                setKeyReady(v)
                setCloud(v)
              }}
              notify={notify}
            />

            <section className="box stack">
              <div className="row split">
                <h3>{inProject ? '当前项目' : '偏好与授权'}</h3>
                {inProject && (
                  <button className="flat" onClick={() => switchProject(globalSpace.id)}>
                    退出项目
                  </button>
                )}
              </div>
              {inProject && (
                <label>
                  项目名称
                  <input
                    value={p.name}
                    maxLength={100}
                    onChange={(e) => patch({ name: e.target.value })}
                    onBlur={() => patch({ name: p.name.trim() || '未命名项目' })}
                  />
                </label>
              )}
              <label>
                系统提示词
                <textarea
                  rows={4}
                  maxLength={4000}
                  value={p.prompt}
                  onChange={(e) => patch({ prompt: e.target.value })}
                />
              </label>
              <label>
                知识库
                <textarea
                  rows={4}
                  placeholder="每行一条"
                  maxLength={30000}
                  value={p.knowledge}
                  onChange={(e) => patch({ knowledge: e.target.value })}
                />
              </label>
              <div className="row split">
                <p>已授权应用 · {api.appLabel(p.allowed) || '无'}</p>
                {p.allowed && (
                  <button
                    onClick={() => {
                      disconnect()
                      setTarget(undefined)
                      patch({ allowed: '' }, '撤销权限', api.appLabel(p.allowed))
                    }}
                  >
                    撤销授权
                  </button>
                )}
              </div>
            </section>

            {inProject && (
              <section className="box row split">
                <label className="inline">
                  <input type="checkbox" checked={withContext} onChange={(e) => include(e.target.checked)} />
                  导出包含提示词和知识库
                </label>
                <button
                  onClick={() =>
                    api.exportCopy('project', api.projectText(p, withContext)).catch((e) => notify(msg(e)))
                  }
                >
                  <Download />
                  导出 YAML
                </button>
              </section>
            )}
          </div>
        )}

        {page === 4 && (
          <div className="page-wrap">
            <div className="page-head">
              <h1>历史</h1>
            </div>
            <section className="box">
              {!p.history.length ? (
                <div className="empty">
                  <History />
                  <h3>还没有记录</h3>
                </div>
              ) : (
                p.history.map((h, i) => (
                  <div key={i} className="event">
                    <span>{new Date(h.at).toLocaleString('zh-CN', { hour12: false })}</span>
                    <div>
                      <strong>{h.task}</strong>
                      <p>{h.detail}</p>
                    </div>
                  </div>
                ))
              )}
            </section>
          </div>
        )}
      </main>

      {/* Collapsible slide-over drawer */}
      <div
        className={'drawer-mask' + (drawer ? ' open' : '')}
        aria-hidden={!drawer}
        onClick={() => setDrawer(false)}
      >
        <aside className={'drawer' + (isMacNative ? ' mac' : '')} onClick={(e) => e.stopPropagation()}>
          <div className="drawer-top" data-tauri-drag-region>
            <button
              className="flat icon"
              onClick={() => setDrawer(false)}
              title="收起侧边栏"
              aria-label="收起侧边栏"
            >
              <PanelLeft />
            </button>
          </div>
          <button
            className="drawer-nav drawer-new"
            onClick={() => {
              if (inProject) switchProject(globalSpace.id)
              selectThread(undefined)
              setTask('')
              setDone('')
              changePage(0)
            }}
          >
            <Plus />
            <span>新任务</span>
          </button>
          <button className={'drawer-nav ' + (page === 2 ? 'active' : '')} onClick={() => changePage(2)}>
            <Layers />
            <span>技能</span>
          </button>
          <button className={'drawer-nav ' + (page === 1 ? 'active' : '')} onClick={() => changePage(1)}>
            <MousePointer2 />
            <span>示范</span>
          </button>
          <button className={'drawer-nav ' + (page === 4 ? 'active' : '')} onClick={() => changePage(4)}>
            <History />
            <span>历史</span>
          </button>

          {threads.length > 0 && (
            <>
              <div className="pop-sep" />
              <div className="drawer-section-head">
                <span>最近</span>
              </div>
              {threads.map((t) => (
                <div key={t.id} className="drawer-thread-row">
                  <button
                    className={'drawer-nav grow ' + (page === 0 && threadId === t.id ? 'active' : '')}
                    disabled={frozen}
                    onClick={() => {
                      selectThread(t.id)
                      changePage(0)
                    }}
                  >
                    <MessageSquare />
                    <span>{t.title}</span>
                  </button>
                  <button
                    className="danger-ghost"
                    title="删除对话"
                    aria-label="删除对话"
                    disabled={frozen}
                    onClick={() => removeThread(t.id)}
                  >
                    <Trash2 />
                  </button>
                </div>
              ))}
            </>
          )}

          <div className="pop-sep" />
          <div className="drawer-section-head">
            <span>项目</span>
            <button
              className="flat icon"
              disabled={frozen}
              title="新建或导入项目"
              onClick={() => {
                setDrawer(false)
                setMenu(true)
              }}
            >
              <Plus />
            </button>
          </div>
          {userProjects.length === 0 ? (
            <button
              className="drawer-nav drawer-muted"
              disabled={frozen}
              onClick={() => {
                setDrawer(false)
                setMenu(true)
              }}
            >
              <Folder />
              <span>新建项目</span>
            </button>
          ) : (
            userProjects.map((q) => (
              <div key={q.id} className="row">
                <button
                  className={'drawer-nav grow ' + (p.id === q.id ? 'active' : '')}
                  disabled={frozen}
                  onClick={() => switchProject(q.id)}
                >
                  <Folder />
                  <span>{q.name}</span>
                </button>
                <button
                  className="danger-ghost"
                  title="删除项目"
                  aria-label="删除项目"
                  disabled={frozen}
                  onClick={() => removeProject(q.id)}
                >
                  <Trash2 />
                </button>
              </div>
            ))
          )}

          <div className="grow" />

          {saved === '保存失败' && <p className="quiet-row">保存失败</p>}

          {api.native && (
            <button
              className="drawer-nav"
              onClick={() => {
                setDrawer(false)
                handleHudToggle()
              }}
            >
              <Keyboard />
              <span>悬浮助手</span>
              {status.shortcuts && <kbd>{api.windowsHost ? 'Ctrl ⇧ J' : '⇧⌘J'}</kbd>}
            </button>
          )}

          <button className={'drawer-nav ' + (page === 3 ? 'active' : '')} onClick={() => changePage(3)}>
            <Settings />
            <span>设置</span>
          </button>
        </aside>
      </div>

      {paramSkill && (
        <div className="overlay" onClick={() => setParamSkill(undefined)}>
          <form
            className="modal stack"
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault()
              try {
                const steps = bind(paramSkill.versions.at(-1)!, paramValues)
                runSkillUnified(paramSkill, steps)
                setParamSkill(undefined)
                setParamValues({})
              } catch (err) {
                notify(msg(err))
              }
            }}
          >
            <h2>{paramSkill.name}</h2>
            {params(paramSkill.versions.at(-1)!).map((name) => (
              <label key={name}>
                {name}
                <input
                  required
                  maxLength={300}
                  placeholder="输入参数"
                  value={paramValues[name] || ''}
                  onChange={(e) => setParamValues({ ...paramValues, [name]: e.target.value })}
                />
              </label>
            ))}
            <div className="row end">
              <button type="button" onClick={() => setParamSkill(undefined)}>
                取消
              </button>
              <button type="submit" className="primary">
                预览步骤
              </button>
            </div>
          </form>
        </div>
      )}
      {/* Scope confirmation modal when launching cross-app skill from WindowBound mode */}
      {scopePrompt && (
        <div className="overlay" onClick={() => setScopePrompt(undefined)}>
          <section className="modal stack" onClick={(e) => e.stopPropagation()}>
            <div className="row split">
              <h2>切换到自动模式？</h2>
              <button className="flat icon" title="关闭" onClick={() => setScopePrompt(undefined)}>
                <X />
              </button>
            </div>
            <p>
              技能「{scopePrompt.skill.name}」面向 {scopePrompt.requiredApp}
              ，当前仅锁定了单个窗口。是否切换到全局自动模式并运行？
            </p>
            <div className="row end">
              <button onClick={() => setScopePrompt(undefined)}>取消</button>
              <button
                className="primary"
                onClick={() => {
                  const pending = scopePrompt
                  setScopePrompt(undefined)
                  try {
                    runSkillUnified(pending.skill, pending.steps, true)
                  } catch (e) {
                    notify(msg(e))
                  }
                }}
              >
                切换并运行
              </button>
            </div>
          </section>
        </div>
      )}

      {/* Project management modal */}
      {menu && (
        <div className="overlay" onClick={() => setMenu(false)}>
          <section className="modal stack" onClick={(e) => e.stopPropagation()}>
            <div className="row split">
              <h2>新建项目</h2>
              <button className="flat icon" title="关闭" onClick={() => setMenu(false)}>
                <X />
              </button>
            </div>
            {userProjects.length > 0 && (
              <div className="stack">
                {userProjects.map((q) => (
                  <div key={q.id} className="row">
                    <button className="project grow" onClick={() => switchProject(q.id)}>
                      <Folder />
                      <span>{q.name}</span>
                      {p.id === q.id && <Check />}
                    </button>
                    <button
                      className="danger-ghost"
                      title="删除项目"
                      aria-label="删除项目"
                      onClick={() => removeProject(q.id)}
                    >
                      <Trash2 />
                    </button>
                  </div>
                ))}
              </div>
            )}
            <form
              className="row"
              onSubmit={(e) => {
                e.preventDefault()
                try {
                  const q = project(checkText(name))
                  switchProject(q.id, q)
                } catch (e) {
                  notify(msg(e))
                }
              }}
            >
              <input
                placeholder="新项目名称"
                maxLength={100}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <button className="primary" disabled={!name.trim()}>
                <Plus />
                创建
              </button>
            </form>
            <button disabled={busy} onClick={() => projectInput.current?.click()}>
              <FileInput />
              导入项目 YAML
            </button>
          </section>
        </div>
      )}

      {message && (
        <div role="status" className="toast" onClick={() => setMessage('')}>
          {message}
        </div>
      )}
    </div>
  )
}

applyTheme(readTheme())
const root = createRoot(document.getElementById('root')!)
api
  .load()
  .then((status) => root.render(<App status={status} />))
  .catch((e) => root.render(<p>无法载入项目，已停止自动保存。{msg(e)}</p>))
