import { getCurrentWindow } from '@tauri-apps/api/window'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { parse, stringify } from 'yaml'
import {
  pack,
  project,
  unpack,
  type Workspace,
  type Skill,
  type Project,
  type Step,
  type Target,
  type Frame,
} from './core.ts'

export const native = isTauri()
export const windowsHost = navigator.userAgent.includes('Windows NT')
export const appLabel = (bundle: string) => bundle.replace(/#[a-f0-9]{64}$/, '')
export const isQuick = native && getCurrentWindow().label === 'quick'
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
export function save(ws: Workspace) {
  const doc = JSON.stringify(ws)
  writes = writes
    .catch(() => {})
    .then(() => (native ? invoke<void>('save', { doc }) : localStorage.setItem(key, doc)))
  return writes
}
export async function exportCopy(kind: 'project' | 'skill', body: string) {
  await writes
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
export async function desktop<T>(op: string, project: string, target?: Target, action?: Step) {
  await writes
  return invoke<T>('desktop', { op, project, target: target ?? null, action: action ?? null })
}
export async function activate(project: string, target: Target) {
  await writes
  return invoke<void>('activate', { project, target })
}
export async function record(project: string, target: Target | undefined, op: string) {
  if (op === 'start') await writes
  return invoke<Step[]>('record', { project, target: target ?? null, op })
}
function parseModelJson(raw: string) {
  const trimmed = raw.trim()
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = (fenced ? fenced[1] : trimmed).trim()
  try {
    return JSON.parse(candidate)
  } catch {
    let depth = 0
    let start = -1
    let inStr = false
    let esc = false
    for (let i = 0; i < trimmed.length; i++) {
      const ch = trimmed[i]
      if (inStr) {
        if (esc) esc = false
        else if (ch === '\\') esc = true
        else if (ch === '"') inStr = false
        continue
      }
      if (ch === '"') inStr = true
      else if (ch === '{') {
        if (depth === 0) start = i
        depth++
      } else if (ch === '}' && depth > 0) {
        depth--
        if (depth === 0 && start >= 0) {
          try {
            return JSON.parse(trimmed.slice(start, i + 1))
          } catch {
            start = -1
          }
        }
      }
    }
    const dsmlAction = trimmed.match(/"kind"\s*:\s*"[^"]+"[^}<]*/)
    if (dsmlAction) {
      try {
        const action = JSON.parse('{' + dsmlAction[0].replace(/,\s*$/, '') + '}')
        const reasonMatch = trimmed.match(/"reason"\s*:\s*"([^"]+)"/)
        return { action, reason: reasonMatch?.[1] || '继续执行下一步' }
      } catch {}
    }
    throw Error('模型未返回有效 JSON：' + trimmed.slice(0, 120))
  }
}
export async function plan(input: unknown, image: Frame) {
  const result = await invoke<string>('plan', { payload: JSON.stringify(input), image })
  return parseModelJson(result)
}
export function on<T>(name: string, fn: (data: T) => void) {
  if (!native) return
  const p = listen<T>(name, (event) => fn(event.payload))
  return () => {
    void p.then((unlisten) => unlisten())
  }
}
export const submitQuick = (text: string) => invoke('quick_task', { text })
export const setCompactMode = (compact: boolean) =>
  native ? invoke<void>('set_compact_mode', { compact }).catch(() => {}) : Promise.resolve()
