import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  ArrowUp,
  ChevronDown,
  ChevronsUpDown,
  Check,
  Monitor,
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
  SquarePen,
  X,
  ShieldCheck,
  Play,
  Pause,
  ArrowUpRight,
  KeyRound,
} from 'lucide-react'
import {
  project,
  describe,
  context,
  localTask,
  checkText,
  validate,
  decision,
  point,
  suggestButton,
  type ButtonHint,
  type Target,
  type Frame,
  type Project,
  type Workspace,
  type Skill,
  type Step,
} from './core'
import { Studio, StepFields, newSkill } from './Studio'
import * as api from './bridge'
import './style.css'

const pages = [
  { label: '运行任务', icon: SquarePen },
  { label: '示范教学', icon: MousePointer2 },
  { label: '技能库', icon: Layers },
  { label: '项目设置', icon: Settings },
  { label: '执行记录', icon: History },
]
type Permissions = { accessibility: boolean; screenRecording: boolean }
type Job = {
  title: string
  steps: Step[]
  history: Step[]
  reason: string
  ai: boolean
  paused: boolean
}
type Status = Awaited<ReturnType<typeof api.load>>
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e))
function Quick() {
  const [text, set] = useState('')
  const el = useRef<HTMLInputElement>(null)
  useEffect(() => api.on('focus-input', () => el.current?.focus()), [])
  return (
    <form
      className="quick"
      onSubmit={(e) => {
        e.preventDefault()
        if (text.trim()) api.submitQuick(text).then(() => set(''))
      }}
    >
      <img src="/mark.svg" />
      <input
        autoFocus
        ref={el}
        maxLength={1500}
        placeholder="输入任务…"
        value={text}
        onChange={(e) => set(e.target.value)}
      />
      <button className="primary" aria-label="发送任务">
        <ArrowUp />
      </button>
    </form>
  )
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
      notify(enabled ? '密钥已填入，仅本次有效' : '已清除密钥')
    } catch (e) {
      notify(msg(e))
    }
  }
  return (
    <section className="box stack">
      <div className="row">
        <h3>DeepSeek Flash</h3>
        {ready && <span className="state">已填写</span>}
      </div>
      <div className="row apiKey">
        <input
          aria-label="API Key"
          type="password"
          disabled={!api.native}
          autoComplete="off"
          spellCheck={false}
          value={value}
          placeholder={api.native ? 'DeepSeek API Key' : '仅限桌面端'}
          onChange={(e) => set(e.target.value)}
        />
        {ready && <button onClick={() => apply('')}>清除密钥</button>}
        <button className="primary" disabled={!api.native || !value.trim()} onClick={() => apply(value)}>
          本次使用
        </button>
      </div>
    </section>
  )
}
function ContextPreview({
  p,
  task,
  target,
  skill,
}: {
  p: Project
  task: string
  target: Target
  skill?: Skill
}) {
  const [open, setOpen] = useState(false)
  const preview = open ? context(p, task, target, [], skill) : undefined
  return (
    <details className="contextPreview" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>参考内容</summary>
      {preview && (
        <div className="stack">
          <strong>系统提示词</strong>
          <p>{preview.prompt || '未设置'}</p>
          <strong>匹配知识 · {preview.knowledge.length} 条</strong>
          <p>{preview.knowledge.join('\n') || '暂无匹配'}</p>
          <strong>示范 · {preview.demonstration?.name || '未附加'}</strong>
          {preview.demonstration && (
            <>
              {preview.demonstration.note && <p>{preview.demonstration.note}</p>}
              {preview.demonstration.steps?.map((step, i) => (
                <div key={i} className="line">
                  <b>{i + 1}</b>
                  {describe(step)}
                </div>
              ))}
            </>
          )}
        </div>
      )}
    </details>
  )
}

function App({ status }: { status: Status }) {
  const [ws, setWs] = useState<Workspace>(status.data)
  const [saved, setSaved] = useState('本地已保存')
  const [page, setPage] = useState(0),
    [menu, setMenu] = useState(false)
  const [name, setName] = useState(''),
    [task, setTask] = useState(''),
    [cloud, setCloud] = useState(true)
  const [job, setJob] = useState<Job>(),
    [busy, setBusy] = useState(false)
  const [draft, setDraft] = useState<Skill>(),
    [demo, setDemo] = useState<Step[]>([])
  const [hints, setHints] = useState<Record<number, { name: string; use: boolean }>>({})
  const snapshot = useRef<{ after: number; buttons: ButtonHint[] }>({ after: 0, buttons: [] })
  const [target, setTarget] = useState<Target>()
  const [choices, setChoices] = useState<Target[]>([])
  const [connected, setConnected] = useState(false)
  const [frame, setFrame] = useState<Frame>()
  const [waiting, setWaiting] = useState('')
  const [recording, setRecording] = useState(false)
  const [adding, setAdding] = useState(false)
  const [stroke, setStroke] = useState<Step>({ kind: 'click', x: 500, y: 500 })
  const [note, annotate] = useState('')
  const [skillRef, chooseSkill] = useState('')
  const [consent, setConsent] = useState(false)
  const [keyReady, setKeyReady] = useState(status.key)
  const [perms, setPerms] = useState<{ accessibility: boolean; screenRecording: boolean }>()
  const [message, setMessage] = useState(''),
    [withContext, include] = useState(false),
    [done, setDone] = useState('')
  const seq = useRef(0),
    timeout = useRef<number>(0)
  const p = ws.projects.find((s) => s.id === ws.current)!
  const allowed = !!target && p.allowed === target.bundle
  const availableSkills = p.skills.filter((s) => s.approved && s.bundle === target?.bundle)
  const selectedSkill = availableSkills.find((s) => s.id === skillRef)
  const locked = !!job || busy || recording
  const frozen = locked || !!draft || !!demo.length
  const projectInput = useRef<HTMLInputElement>(null)
  const refresh = () =>
    api
      .windows()
      .then(setChoices)
      .catch((e) => notify(msg(e)))
  useEffect(() => {
    void refresh()
  }, [])
  function notify(s: string) {
    setMessage(s)
    clearTimeout(timeout.current)
    timeout.current = window.setTimeout(() => setMessage(''), 5000)
  }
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
  useEffect(() => {
    let live = true
    setSaved('保存中…')
    api
      .save(ws)
      .then(() => {
        if (live) setSaved('本地已保存')
      })
      .catch((e) => {
        if (live) {
          setSaved('保存失败')
          notify(msg(e))
        }
      })
    return () => {
      live = false
    }
  }, [ws])
  const callbacks = useRef({ stop: () => {}, quick: (_s: string) => {} })
  callbacks.current = {
    stop: () => cancel(),
    quick: (s) => {
      if (locked || demo.length || draft || menu) {
        notify('请先结束当前操作')
        return
      }
      setPage(0)
      setTask(s)
      chooseSkill('')
      setConsent(false)
      setDone('')
      notify('任务已填入，请在主窗口确认发送')
    },
  }
  useEffect(() => {
    const a = api.on('stop', () => callbacks.current.stop()),
      b = api.on<string>('quick-task', (s) => callbacks.current.quick(s))
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape' || (e.metaKey && e.shiftKey && e.code === 'KeyK')) callbacks.current.stop()
      if (api.native && e.metaKey && e.shiftKey && e.code === 'KeyJ') {
        e.preventDefault()
        void api.showQuick()
      }
    }
    window.addEventListener('keydown', escape)
    return () => {
      a?.()
      b?.()
      window.removeEventListener('keydown', escape)
    }
  }, [])
  function disconnect() {
    setConnected(false)
    setFrame(undefined)
    setConsent(false)
    chooseSkill('')
    setJob(undefined)
    if (api.native) void api.desktop('disconnect', p.id).catch(() => {})
  }
  function cancel() {
    setMenu(false)
    seq.current++
    if (recording) {
      setRecording(false)
      snapshot.current = { after: 0, buttons: [] }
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
    setHints({})
    snapshot.current = { after: 0, buttons: [] }
    annotate('')
    setStroke({ kind: 'click', x: 500, y: 500 })
  }
  function changePage(next: number) {
    if (locked) return notify('请先停止或完成任务')
    if (demo.length && page !== next) return notify('请生成草稿或清空示范')
    if (draft && page !== next) return notify('请先保存或退出编辑')
    setPage(next)
    setAdding(false)
    chooseSkill('')
    setMenu(false)
    setDone('')
    setConsent(false)
  }
  function switchProject(id: string, added?: Project) {
    seq.current++
    disconnect()
    clearDemo()
    setTarget(undefined)
    setWs({ current: id, projects: added ? [...ws.projects, added] : ws.projects })
    setTask('')
    include(false)
    setMenu(false)
    setDone('')
    setPage(added ? 3 : 0)
    setName('')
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
  async function work(label: string, fn: (id: number) => Promise<void>) {
    if (busy) return
    const token = ++seq.current
    setBusy(true)
    setWaiting(label)
    setDone('')
    try {
      await fn(token)
    } catch (e) {
      if (token === seq.current) {
        setRecording(false)
        setJob(undefined)
        setConsent(false)
        notify(msg(e))
        patch({}, label, '未完成或用户拒绝')
        if (label !== '请求切换应用') disconnect()
      }
    } finally {
      if (token === seq.current) {
        setBusy(false)
        setWaiting('')
      }
    }
  }
  async function observe(id: number) {
    const next = await api.desktop<Frame>('observe', p.id, target)
    if (id !== seq.current) throw Error('已停止')
    setFrame(next)
    return next
  }
  function connect() {
    if (connected) {
      disconnect()
      return
    }
    void work('连接 DSH', async (id) => {
      await api.desktop('connect', p.id, target)
      if (seq.current !== id) return
      await observe(id)
      setConnected(true)
      patch({}, '已连接', target!.name + ' · 窗口 #' + target!.id)
    })
  }
  function selectWindow(value: string) {
    disconnect()
    setDone('')
    setTarget(choices.find((w) => String(w.id) === value))
  }
  function grant() {
    if (!target) return
    disconnect()
    patch({ allowed: allowed ? '' : target.bundle }, allowed ? '已撤销授权' : '已授权应用', target.name)
  }
  async function think(token: number, title: string, history: Step[], shot: Frame) {
    if (history.length >= 12) {
      setDone('已达到 12 步上限，请检查目标窗口后继续。')
      setJob(undefined)
      setConsent(false)
      return
    }
    setWaiting('DeepSeek Flash 正在判断下一步…')
    const raw = await api.plan(context(p, title, target!, history, selectedSkill), shot)
    if (token !== seq.current) return
    const response = decision(raw)
    if ('action' in response) {
      setJob({
        title,
        steps: [response.action],
        reason: response.reason,
        ai: true,
        history,
        paused: false,
      })
    } else {
      const info = 'done' in response ? '模型反馈 · ' + response.done : '已停止 · ' + response.blocked
      setDone(info)
      patch({}, 'DeepSeek Flash', 'done' in response ? '模型报告已完成，待人工核对' : '模型主动停止')
      setConsent(false)
      setJob(undefined)
    }
  }
  function start() {
    if (!connected || !target || !task.trim() || locked) return
    if (cloud) {
      if (!keyReady || !consent) return
      void work('分析任务', async (token) => think(token, task, [], await observe(token)))
    } else {
      try {
        queue('本地指令', [localTask(task)])
      } catch (e) {
        notify(msg(e))
      }
    }
  }
  function queue(title: string, steps: Step[]) {
    if (!connected || !target) throw Error('请先在运行页连接目标窗口')
    const safe = validate(steps)
    setPage(0)
    setConsent(false)
    setDone('')
    setJob({
      title,
      steps: safe,
      history: [],
      reason: '请确认目标窗口和焦点仍然正确。',
      ai: false,
      paused: false,
    })
  }
  function approve() {
    if (!job || job.paused || !target || busy) return
    const step = job.steps[0]
    void work('等待单次授权', async (token) => {
      await api.desktop('execute', p.id, target, step)
      if (token !== seq.current) return
      patch({}, target.name, '已批准并派发 · ' + describe(step, true))
      setWaiting('正在重新观察窗口…')
      await new Promise((resolve) => setTimeout(resolve, 550))
      if (token !== seq.current) return
      const shot = await observe(token)
      const history = [...job.history, step]
      if (job.ai) {
        await think(token, job.title, history, shot)
        return
      }
      if (job.steps.length > 1) setJob({ ...job, steps: job.steps.slice(1), history })
      else {
        setJob(undefined)
        setTask('')
        setDone('已派发 ' + history.length + ' 步，请核对结果')
      }
    })
  }
  async function scanButtons() {
    if (!connected || !target) return []
    try {
      return await api.desktop<ButtonHint[]>('buttons', p.id, target)
    } catch {
      return []
    }
  }
  function receiveEvents(rows: Step[]) {
    const { after, buttons } = snapshot.current
    if (rows.length <= after) return false
    // Never guess later targets from a single sample when several events arrive together.
    const name = suggestButton(rows[after], buttons)
    if (name) setHints((h) => ({ ...h, [after]: { name, use: false } }))
    snapshot.current = { after: rows.length, buttons: [] }
    setDemo(rows)
    return true
  }
  function toggleRecord() {
    if (!target) return
    void work(recording ? '结束示范' : '开始示范', async (id) => {
      if (!recording) {
        const buttons = await scanButtons()
        if (seq.current !== id) return
        snapshot.current = { after: 0, buttons }
        setHints({})
        setAdding(false)
      }
      const events = await api.record(p.id, target, recording ? 'stop' : 'start')
      if (seq.current !== id) return
      receiveEvents(events)
      if (recording && !events.length) notify('没有录到目标窗口操作，可手动补充步骤')
      if (recording) snapshot.current = { after: 0, buttons: [] }
      setRecording(!recording)
    })
  }
  useEffect(() => {
    if (!recording || !target || busy) return
    let live = true
    const token = seq.current
    let timer = 0
    async function poll() {
      try {
        const rows = await api.record(p.id, target!, 'poll')
        if (!live || token !== seq.current) return
        const changed = receiveEvents(rows)
        if (rows.length >= 20) {
          setRecording(false)
          snapshot.current = { after: 0, buttons: [] }
          notify('已记录 20 步，自动停止')
          return
        }
        if (changed && connected) {
          const buttons = await scanButtons()
          if (!live || token !== seq.current) return
          snapshot.current = { after: rows.length, buttons }
        }
        timer = window.setTimeout(poll, 350)
      } catch (e) {
        if (live && token === seq.current) {
          callbacks.current.stop()
          notify(msg(e))
        }
      }
    }
    timer = window.setTimeout(poll, 350)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [recording, busy, target, p.id, connected])
  function finish() {
    if (!target || !allowed) return
    try {
      const chosen = demo.map((s, i) =>
        s.kind === 'click' && hints[i]?.use ? { kind: 'button', name: hints[i].name } : s,
      )
      const skill = newSkill(target.name + ' 操作示范', validate(chosen, true), target.bundle, note)
      patch({ skills: [skill, ...p.skills] }, '示范教学', '已生成 ' + demo.length + ' 步草稿')
      setDraft(skill)
      clearDemo()
      setPage(2)
    } catch (e) {
      notify(msg(e))
    }
  }
  const current = pages[page]
  const idle = page === 0 && !connected
  function nav(i: number) {
    const { icon: Icon, label } = pages[i]
    return (
      <button
        key={i}
        className={'nav ' + (page === i ? 'active' : '')}
        title={label}
        aria-current={page === i ? 'page' : undefined}
        onClick={() => changePage(i)}
      >
        <Icon />
        <span>{label}</span>
      </button>
    )
  }
  return (
    <div className="shell">
      <input
        type="file"
        hidden
        ref={projectInput}
        accept=".yaml,.yml"
        onChange={(e) => {
          void readFile(e.target.files?.[0])
          e.target.value = ''
        }}
      />{' '}
      <aside>
        <div className="brand">
          <img alt="" src="/mark.svg" />
          TeachDesk
        </div>
        <button className="project" title={p.name} disabled={frozen} onClick={() => setMenu(true)}>
          <Folder />
          <span>{p.name}</span>
          <ChevronsUpDown />
        </button>
        <nav>{[0, 1, 2, 4].map(nav)}</nav>
        <div className="grow" />
        {saved === '保存失败' && (
          <strong className="bad" role="alert">
            保存失败
          </strong>
        )}
        {api.native && (
          <button
            className="nav"
            title="快速输入"
            onClick={() => api.showQuick().catch((e) => notify(msg(e)))}
          >
            <Keyboard />
            <span>快速输入</span>
            {status.shortcuts && <kbd>⇧⌘J</kbd>}
          </button>
        )}
        {nav(3)}
      </aside>
      <main key={page}>
        <article className={idle ? 'idle' : ''}>
          <div className="title">
            <h1>{job ? '任务确认' : page === 0 ? '新任务' : current.label}</h1>
            <div className="grow" />
            {page === 0 && !locked && !connected && api.native && status.dsh && (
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
            {locked && (
              <button className="stop" onClick={cancel} title="停止">
                <CircleStop />
                停止 <kbd>{status.shortcuts ? '⇧⌘K' : 'Esc'}</kbd>
              </button>
            )}
          </div>
          {page === 0 && !connected && perms && (
            <div className="row permissions">
              <span>辅助功能 {perms.accessibility ? '已开启' : '未授权'}</span>
              <span>屏幕录制 {perms.screenRecording ? '已开启' : '未授权'}</span>
              <div className="grow" />
              <button className="flat" onClick={() => api.revealHelper().catch((e) => notify(msg(e)))}>
                定位授权程序
                <ArrowUpRight />
              </button>
              <button className="flat" title="收起" onClick={() => setPerms(undefined)}>
                <X />
              </button>
            </div>
          )}
          {page <= 1 && !job && (
            <section className={page === 0 ? 'taskPanel' : 'targetOnly'}>
              <div className="target row">
                <Monitor />
                <div className="selector grow">
                  <select
                    className="grow"
                    aria-label="目标窗口"
                    disabled={frozen}
                    value={target?.id || ''}
                    onChange={(e) => selectWindow(e.target.value)}
                  >
                    <option value="">{api.native ? '选择窗口' : '选择窗口（仅桌面端）'}</option>
                    {api.native && !choices.length && <option disabled>暂无可用窗口</option>}
                    {choices.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name}
                        {choices.filter((other) => other.pid === w.pid).length > 1 &&
                          ' · ' + w.width + ' × ' + w.height}{' '}
                        · #{w.id}
                      </option>
                    ))}
                  </select>
                  <ChevronDown />
                </div>
                <button
                  className="flat icon"
                  title="刷新窗口"
                  disabled={frozen}
                  onClick={() => {
                    disconnect()
                    setTarget(undefined)
                    void refresh()
                  }}
                >
                  <RefreshCw />
                </button>
                {target && !allowed && (
                  <button disabled={frozen} className="primary" onClick={grant}>
                    {p.allowed ? '更换授权应用' : '授权此应用'}
                  </button>
                )}
                {allowed && (
                  <>
                    <button
                      className="flat"
                      title="切到前台"
                      disabled={locked}
                      onClick={() =>
                        work('请求切换应用', async (token) => {
                          await api.activate(p.id, target!)
                          if (token === seq.current) patch({}, '已验证前台应用', target!.name)
                        })
                      }
                    >
                      <ArrowUpRight />
                    </button>
                    <button disabled={locked} className={connected ? '' : 'primary'} onClick={connect}>
                      {connected ? '断开 DSH' : '连接 DSH'}
                    </button>
                  </>
                )}
              </div>
              {target && !allowed && p.allowed && <p className="notice">将替换 {p.allowed} 的授权</p>}
              {page === 0 && (
                <div className="composer">
                  <textarea
                    aria-label="输入任务"
                    disabled={locked}
                    value={task}
                    maxLength={1500}
                    placeholder={cloud ? '输入任务…' : '本地指令，如「向下滚动 3 行」'}
                    onChange={(e) => {
                      setTask(e.target.value)
                      setConsent(false)
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                        e.preventDefault()
                        start()
                      }
                    }}
                  />
                  <div className="row actions">
                    <div className="mode selector">
                      <select
                        aria-label="执行方式"
                        value={cloud ? 'ai' : 'local'}
                        disabled={locked}
                        onChange={(e) => {
                          setCloud(e.target.value === 'ai')
                          setConsent(false)
                          chooseSkill('')
                        }}
                      >
                        <option value="ai">DeepSeek Flash</option>
                        <option value="local">本地指令</option>
                      </select>
                      <ChevronDown />
                    </div>
                    {cloud && connected && availableSkills.length > 0 && (
                      <select
                        className="reference"
                        aria-label="示范参考"
                        disabled={locked}
                        value={selectedSkill?.id || ''}
                        onChange={(e) => {
                          chooseSkill(e.target.value)
                          setConsent(false)
                        }}
                      >
                        <option value="">不附加示范</option>
                        {availableSkills.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                      </select>
                    )}
                    <div className="grow" />
                    {!keyReady && cloud && (
                      <button className="flat key" title="填写 API Key" onClick={() => changePage(3)}>
                        <KeyRound />
                        填写密钥
                      </button>
                    )}
                    <button
                      className="send primary"
                      title="开始任务"
                      disabled={
                        locked || !connected || !task.trim() || (cloud && (!consent || !keyReady))
                      }
                      onClick={start}
                    >
                      <ArrowUp />
                    </button>
                  </div>
                </div>
              )}
            </section>
          )}
          {page === 0 && (
            <>
              {api.native && !status.dsh && <p role="alert">未安装 DSH</p>}
              {cloud && connected && target && !locked && (
                <ContextPreview p={p} target={target} task={task} skill={selectedSkill} />
              )}
              {cloud && keyReady && connected && !locked && (
                <label className="inline cloud">
                  <input
                    type="checkbox"
                    disabled={locked}
                    checked={consent}
                    onChange={(e) => setConsent(e.target.checked)}
                  />
                  允许 DeepSeek 接收窗口
                  {frame?.mimeType === 'text/plain' ? '控件文本' : '截图'}
                  、任务、项目参考内容与本次步骤，可能计费。
                </label>
              )}
              {job && (
                <section className="box stack approval">
                  <div className="row">
                    <ShieldCheck />
                    <h3>
                      {job.paused
                        ? '已暂停'
                        : '第 ' +
                          (job.history.length + 1) +
                          ' 步 · ' +
                          target?.name +
                          ' · #' +
                          target?.id}
                    </h3>
                  </div>
                  <strong>{describe(job.steps[0])}</strong>
                  {job.ai && <p>{job.reason}</p>}
                  <div className="row end">
                    <button disabled={busy} onClick={() => setJob({ ...job, paused: !job.paused })}>
                      {job.paused ? <Play /> : <Pause />}
                      {job.paused ? '继续' : '暂停'}
                    </button>
                    <button className="primary" disabled={busy || job.paused} onClick={approve}>
                      确认操作
                      <ArrowUpRight />
                    </button>
                  </div>
                </section>
              )}
            </>
          )}
          {busy && <p className="info">{waiting}…</p>}
          {done && (
            <div className="info row">
              <CheckCircle2 />
              {done}
            </div>
          )}
          {page === 1 && (
            <section className="box stack">
              <div className="row split">
                <h3 className="row">
                  {recording ? '正在记录 · ' + target?.name + ' · ' + demo.length + '/20' : '操作步骤'}
                </h3>
                <div className="row">
                  {allowed && !recording && demo.length < 20 && (
                    <button className="flat" disabled={busy} onClick={() => setAdding(!adding)}>
                      {adding ? '收起' : '手动添加'}
                    </button>
                  )}
                  {(recording || !demo.length) && (
                    <button
                      className="primary"
                      title={connected ? '记录点击和滚动，在本机识别按钮' : '记录点击和滚动'}
                      disabled={busy || !allowed || (!!demo.length && !recording)}
                      onClick={toggleRecord}
                    >
                      {recording ? <CircleStop /> : <CircleDot />}
                      {recording ? '结束录制' : '开始录制'}
                    </button>
                  )}
                </div>
              </div>
              {!recording && adding && (
                <>
                  <div className="row">
                    <StepFields s={stroke} change={setStroke} />
                    <button
                      disabled={busy || !allowed || demo.length >= 20}
                      onClick={() => {
                        try {
                          setDemo(validate([...demo, stroke], true))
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
                </>
              )}
              {demo.map((step, i) => (
                <div key={i} className="line taught">
                  <b>{i + 1}</b>
                  <span>{describe(step)}</span>
                  {step.kind === 'click' && hints[i] && (
                    <label className="inline hintChoice">
                      <input
                        type="checkbox"
                        checked={hints[i].use}
                        disabled={recording || busy}
                        onChange={(e) =>
                          setHints({ ...hints, [i]: { ...hints[i], use: e.target.checked } })
                        }
                      />
                      改用按钮「{hints[i].name}」
                    </label>
                  )}
                </div>
              ))}
              {demo.length > 0 && !recording && (
                <>
                  <input
                    value={note}
                    maxLength={500}
                    placeholder="操作说明（可选）"
                    onChange={(e) => annotate(e.target.value)}
                  />
                  <div className="row end">
                    <button onClick={clearDemo}>清空示范</button>
                    <button
                      onClick={() => {
                        const keep = { ...hints }
                        delete keep[demo.length - 1]
                        setHints(keep)
                        setDemo(demo.slice(0, -1))
                      }}
                    >
                      撤销一步
                    </button>
                    <button className="primary" onClick={finish}>
                      生成技能草稿
                    </button>
                  </div>
                </>
              )}
            </section>
          )}
          {page <= 1 && connected && frame && (
            <section className="box stack">
              <div className="row split">
                <h3 className="row">{frame.mimeType === 'text/plain' ? '控件预览' : '窗口预览'}</h3>
                <button
                  disabled={locked}
                  onClick={() =>
                    work('观察窗口', async (token) => {
                      await observe(token)
                    })
                  }
                >
                  <RefreshCw />
                  重新观察
                </button>
              </div>
              {frame.mimeType === 'text/plain' ? (
                <pre>{frame.data}</pre>
              ) : (
                <>
                  <div
                    className="screen"
                    onClick={(e) => {
                      if (locked) return
                      const r = e.currentTarget.getBoundingClientRect()
                      const pos = point((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height)
                      if (page === 1) {
                        setAdding(true)
                        setStroke({ kind: 'click', ...pos })
                      } else {
                        setConsent(false)
                        setCloud(false)
                        setTask('点击 ' + pos.x + ',' + pos.y)
                      }
                    }}
                  >
                    <img
                      src={'data:' + frame.mimeType + ';base64,' + frame.data}
                      alt="所选窗口最新截图"
                    />
                    {job && 'x' in job.steps[0] && (
                      <span
                        className="cross"
                        style={{ left: job.steps[0].x / 10 + '%', top: job.steps[0].y / 10 + '%' }}
                      />
                    )}
                  </div>
                </>
              )}
            </section>
          )}
          {page === 2 && (
            <Studio
              {...{ draft, setDraft, notify }}
              skills={p.skills}
              teach={() => changePage(1)}
              bundle={p.allowed}
              run={(s, steps) => {
                if (s.bundle !== target?.bundle) throw Error('请先在运行页连接 ' + s.bundle)
                queue(s.name, steps)
              }}
              save={(s) => {
                patch(
                  { skills: [s, ...p.skills.filter((x) => x.id !== s.id)] },
                  s.name,
                  s.approved ? '技能已审核启用' : '已保存草稿',
                )
                setDraft(undefined)
              }}
            />
          )}
          {page === 3 && (
            <>
              <ModelSettings
                ready={keyReady}
                update={(v) => {
                  setKeyReady(v)
                  setCloud(v)
                }}
                notify={notify}
              />
              <section className="box stack">
                <div className="row">
                  <h3>项目</h3>
                  <div className="grow" />
                  <button onClick={() => setMenu(true)}>管理项目</button>
                </div>
                <label>
                  名称
                  <input
                    value={p.name}
                    maxLength={100}
                    onChange={(e) => patch({ name: e.target.value })}
                    onBlur={() => patch({ name: p.name.trim() || '桌面助手' })}
                  />
                </label>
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
                    rows={5}
                    placeholder="每行一条"
                    maxLength={30000}
                    value={p.knowledge}
                    onChange={(e) => patch({ knowledge: e.target.value })}
                  />
                </label>
                <div className="row split">
                  <p>已授权应用 · {p.allowed || '无'}</p>
                  {p.allowed && (
                    <button
                      onClick={() => {
                        disconnect()
                        setTarget(undefined)
                        patch({ allowed: '' }, '撤销权限', p.allowed)
                      }}
                    >
                      撤销授权
                    </button>
                  )}
                </div>{' '}
              </section>
              <section className="box stack">
                <h3>导出项目</h3>
                <div className="row split">
                  <label className="inline">
                    <input
                      type="checkbox"
                      checked={withContext}
                      onChange={(e) => include(e.target.checked)}
                    />
                    包含提示词和知识库
                  </label>
                  <button
                    onClick={() =>
                      api
                        .exportCopy('project', api.projectText(p, withContext))
                        .catch((e) => notify(msg(e)))
                    }
                  >
                    <Download />
                    导出 YAML
                  </button>
                </div>
              </section>
            </>
          )}
          {page === 4 && (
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
          )}
        </article>
      </main>
      {menu && (
        <div className="overlay" onClick={() => setMenu(false)}>
          <section className="modal stack" onClick={(e) => e.stopPropagation()}>
            <div className="row split">
              <h2>切换项目</h2>
              <button className="flat" title="关闭" onClick={() => setMenu(false)}>
                <X />
              </button>
            </div>
            {ws.projects.map((q) => (
              <button key={q.id} className="project" onClick={() => switchProject(q.id)}>
                <Folder />
                {q.name}
                <div className="grow" />
                {p.id === q.id && <Check />}
              </button>
            ))}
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
const root = createRoot(document.getElementById('root')!)
if (api.isQuick) root.render(<Quick />)
else
  api
    .load()
    .then((status) => root.render(<App status={status} />))
    .catch((e) => root.render(<p>无法载入项目，已停止自动保存。{msg(e)}</p>))
