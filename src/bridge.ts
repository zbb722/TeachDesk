import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { parse, stringify } from 'yaml'
import {
  pack,
  project,
  unpack,
  parseModelJson,
  type Workspace,
  type Skill,
  type Project,
  type Step,
  type Target,
  type Frame,
} from './core.ts'
import { RESUME_TTL_MS, type TaskResumeBody, type TaskResumeRecord, type TaskResumeStatus } from './task.ts'

export const native = isTauri()
export const windowsHost = navigator.userAgent.includes('Windows NT')
export const appLabel = (bundle: string) => bundle.replace(/#[a-f0-9]{64}$/, '')
export const showQuick = () => invoke('show_quick')
const key = 'teachdesk.v2'
export async function load() {
  const info = native
    ? await invoke<{ doc: string; shortcuts: boolean; dsh: boolean; key: boolean }>('load')
    : { doc: localStorage.getItem(key), shortcuts: false, dsh: false, key: false }
  const base: Project = { ...project('通用'), standalone: true }
  const data: Workspace = info.doc ? JSON.parse(info.doc) : { projects: [base], current: base.id }
  if (!data.projects.some((p) => p.id === data.current)) throw Error('项目索引异常，已停止自动保存')
  if (!data.projects.some((p) => p.standalone)) {
    if (
      data.projects.length === 1 &&
      (data.projects[0].name === '桌面助手' || data.projects[0].name === '默认项目')
    ) {
      data.projects[0].standalone = true
    } else {
      data.projects.unshift(base)
    }
  }
  return { ...info, data }
}
let writes = Promise.resolve()
let pendingDoc: string | null = null
let saveTimer: ReturnType<typeof setTimeout> | null = null

function commitDoc(doc: string) {
  writes = writes
    .catch(() => {})
    .then(() => (native ? invoke<void>('save', { doc }) : localStorage.setItem(key, doc)))
  return writes
}

let pendingSave:
  | {
      promise: Promise<void>
      resolve: () => void
      reject: (error: unknown) => void
    }
  | undefined

export function flushSave() {
  if (saveTimer !== null) clearTimeout(saveTimer)
  saveTimer = null
  if (pendingDoc === null) return writes
  const result = commitDoc(pendingDoc)
  pendingDoc = null
  if (pendingSave) {
    result.then(pendingSave.resolve, pendingSave.reject)
    pendingSave = undefined
  }
  return result
}

export function save(ws: Workspace, debounceMs = 0) {
  pendingDoc = JSON.stringify(ws)
  if (debounceMs <= 0) return flushSave()
  if (saveTimer !== null) clearTimeout(saveTimer)
  saveTimer = setTimeout(flushSave, debounceMs)
  if (!pendingSave) {
    let resolve!: () => void
    let reject!: (error: unknown) => void
    const promise = new Promise<void>((ok, fail) => {
      resolve = ok
      reject = fail
    })
    pendingSave = { promise, resolve, reject }
  }
  return pendingSave.promise
}
export async function exportCopy(kind: 'project' | 'skill', body: string) {
  await flushSave()
  if (native) return invoke<boolean>('export_copy', { kind, body })
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([body], { type: 'application/octet-stream' }))
  link.download = { project: 'TeachDesk.yaml', skill: 'SKILL.md' }[kind]
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 2000)
  return true
}
export const projectText = (p: Project, withContext: boolean) => stringify(pack(p, withContext))
export const fromText = (text: string) => unpack(parse(text, { maxAliasCount: 0, version: '1.2' }))
export function markdown(s: Skill) {
  return (
    '---\n' +
    stringify({ name: 'desktop-' + s.id.slice(0, 8), description: s.name }) +
    '---\n\n# ' +
    s.name +
    '\n\n' +
    s.note +
    '\n\n目标应用为 ' +
    s.bundle +
    '。按名称点击要求窗口内唯一匹配，找不到时停止。坐标按窗口千分比定位，逐步核对并请求审批。\n\n~~~yaml\n' +
    stringify({ steps: s.versions.at(-1) }) +
    '~~~\n'
  )
}
export const stop = () => {
  if (native) void invoke('cancel')
}
export const revealHelper = () => invoke<void>('reveal_helper')
export const setKey = (value: string) => invoke<boolean>('set_key', { value })
export const windows = () => (native ? invoke<Target[]>('windows') : Promise.resolve([]))
// A late disconnect must never tear down the next project's newly opened session.
let closing = Promise.resolve()
export async function desktop<T>(
  op: string,
  project: string,
  target?: Target,
  options: {
    action?: Step
    includeImage?: boolean
    highlight?: boolean
    ticket?: number
    runId?: string
    actionId?: string
    actionOrdinal?: number
    taskRevision?: number
    verifyOnly?: boolean
  } = {},
) {
  if (op === 'disconnect') {
    closing = closing.catch(() => {}).then(() => invoke<void>('desktop', { op, project, target: null }))
    await closing
    return undefined as T
  }
  if (op === 'connect' || op === 'connect_global' || op === 'buttons') {
    const previous = closing
    await Promise.all([previous, flushSave()])
    if (previous !== closing) throw Error('已停止')
  }
  return invoke<T>('desktop', {
    op,
    project,
    target: target ?? null,
    ...options,
  })
}
export const setHighlight = (visible: boolean) => invoke<void>('set_highlight', { visible })
export const previewObservation = (observationId: string, project: string) =>
  invoke<Frame>('preview_observation', { observationId, project })
export async function activate(project: string, target: Target) {
  await flushSave()
  return invoke<void>('activate', { project, target })
}
export async function record(project: string, target: Target | undefined, op: string) {
  if (op === 'start') await flushSave()
  return invoke<import('./skill.ts').RawRecordedEvent[]>('record', { project, target: target ?? null, op })
}
export { parseModelJson }
export async function plan(input: unknown, image: Frame, project: string, ticket?: number) {
  if (!image.observationId) throw Error('窗口画面已过期，请重新观察')
  const result = await invoke<string>('plan', {
    project,
    payload: JSON.stringify(input),
    observationId: image.observationId,
    ticket,
  })
  return parseModelJson(result)
}
export function on<T>(name: string, fn: (data: T) => void) {
  if (!native) return
  const p = listen<T>(name, (event) => fn(event.payload))
  return () => {
    void p.then((unlisten) => unlisten())
  }
}
export const setCompactMode = (compact: boolean, opts?: { height?: number; focus?: boolean }) =>
  native
    ? invoke<void>('set_compact_mode', {
        compact,
        ...(opts?.height !== undefined ? { height: opts.height } : {}),
        ...(opts?.focus !== undefined ? { focus: opts.focus } : {}),
      }).catch(() => {})
    : Promise.resolve()

export const liveControl = <T = void>(
  op: 'arm' | 'disarm' | 'press' | 'ready' | 'finish' | 'pause_for_input' | 'resume_from_input',
  ticket?: number,
  key?: string,
  task?: { project: string; runId: string },
) => invoke<T>('live_control', { op, ticket, key, ...task })

const resumeKey = (projectId: string) => `teachdesk.resume.${projectId}`

export async function taskLoad(project: string): Promise<TaskResumeRecord | null> {
  if (native) {
    await flushSave()
    return invoke<TaskResumeRecord | null>('task_load', { project })
  }
  const raw = localStorage.getItem(resumeKey(project))
  if (!raw) return null
  try {
    const rec = JSON.parse(raw) as TaskResumeRecord
    if (Date.now() - rec.updatedAt > RESUME_TTL_MS) {
      localStorage.removeItem(resumeKey(project))
      return null
    }
    return rec
  } catch {
    localStorage.removeItem(resumeKey(project))
    return null
  }
}

export async function taskCreate(
  project: string,
  runId: string,
  status: TaskResumeStatus,
  body: TaskResumeBody,
): Promise<TaskResumeRecord> {
  if (native) {
    await flushSave()
    return invoke<TaskResumeRecord>('task_create', {
      project,
      runId,
      status,
      body: JSON.stringify(body),
    })
  }
  const rec: TaskResumeRecord = {
    projectId: project,
    runId,
    revision: 1,
    status,
    updatedAt: Date.now(),
    body,
  }
  localStorage.setItem(resumeKey(project), JSON.stringify(rec))
  return rec
}

export async function taskUpdate(
  project: string,
  runId: string,
  revision: number,
  status: TaskResumeStatus,
  body: TaskResumeBody,
): Promise<TaskResumeRecord> {
  if (native) {
    return invoke<TaskResumeRecord>('task_update', {
      project,
      runId,
      revision,
      status,
      body: JSON.stringify(body),
    })
  }
  const cur = await taskLoad(project)
  if (!cur || cur.runId !== runId || cur.revision !== revision) {
    throw Error('任务断点已过期或发生并发修改，请刷新后重试')
  }
  const next: TaskResumeRecord = {
    projectId: project,
    runId,
    revision: revision + 1,
    status,
    updatedAt: Date.now(),
    body,
  }
  localStorage.setItem(resumeKey(project), JSON.stringify(next))
  return next
}

export async function taskClaim(project: string, runId: string, revision: number): Promise<TaskResumeRecord> {
  if (native) {
    await flushSave()
    return invoke<TaskResumeRecord>('task_claim', { project, runId, revision })
  }
  const cur = await taskLoad(project)
  if (!cur || cur.runId !== runId || cur.revision !== revision) {
    throw Error('该任务已在恢复中或状态已变化')
  }
  const hasPending = cur.body.pending?.state === 'prepared' || cur.body.pending?.state === 'unknown'
  const nextBody: TaskResumeBody = {
    ...cur.body,
    verifyOnly: cur.body.verifyOnly || hasPending,
  }
  const next: TaskResumeRecord = {
    projectId: project,
    runId,
    revision: revision + 1,
    status: nextBody.verifyOnly ? 'needs_verify' : 'running',
    updatedAt: Date.now(),
    body: nextBody,
  }
  localStorage.setItem(resumeKey(project), JSON.stringify(next))
  return next
}

export function taskReview(
  project: string,
  runId: string,
  revision: number,
  ticket: number,
  observationId: string,
) {
  return invoke<TaskResumeRecord>('task_review', { project, runId, revision, ticket, observationId })
}

export async function taskClear(
  project: string,
  opts?: { runId?: string; threadId?: string },
): Promise<boolean> {
  if (native) {
    return invoke<boolean>('task_clear', {
      project,
      runId: opts?.runId ?? null,
      threadId: opts?.threadId ?? null,
    })
  }
  const cur = await taskLoad(project)
  if (!cur) return false
  if (opts?.runId && cur.runId !== opts.runId) return false
  if (opts?.threadId && cur.body.threadId !== opts.threadId) return false
  localStorage.removeItem(resumeKey(project))
  return true
}
