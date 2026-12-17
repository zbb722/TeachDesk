import { useState } from 'react'
import {
  Plus,
  ChevronUp,
  ChevronDown,
  Trash2,
  Check,
  Play,
  FileDown,
  BookOpen,
  SquarePen,
  MousePointer2,
} from 'lucide-react'
import { bind, params, checkText, validate, describe, uid, keys, type Skill, type Step } from './core.ts'
import { appLabel, exportCopy, markdown, windowsHost } from './bridge.ts'

export function StepFields({ s, change }: { s: Step; change: (next: Step) => void }) {
  return (
    <div className="row controls">
      <select
        aria-label="操作类型"
        value={s.kind}
        onChange={(e) => {
          const kind = e.target.value
          if (kind === 'type') change({ kind, text: '' })
          if (kind === 'button') change({ kind, name: '' })
          if (kind === 'click') change({ kind, x: 500, y: 500 })
          if (kind === 'key') change({ kind, key: 'tab' })
          if (kind === 'scroll') change({ kind, x: 500, y: 500, delta: -3 })
        }}
      >
        <option value="click">坐标点击</option>
        {(!windowsHost || s.kind === 'button') && <option value="button">按名称点击</option>}
        <option value="type">输入文字</option>
        <option value="key">按键</option>
        <option value="scroll">滚动</option>
      </select>
      {s.kind === 'button' && (
        <input
          aria-label="按钮名称"
          maxLength={100}
          placeholder="按钮名称"
          value={s.name}
          onChange={(e) => change({ ...s, name: e.target.value })}
        />
      )}
      {s.kind === 'type' && (
        <input
          aria-label="输入内容"
          placeholder="输入文字或 {{参数}}"
          value={s.text}
          onChange={(e) => change({ ...s, text: e.target.value })}
        />
      )}
      {s.kind === 'key' && (
        <select aria-label="按键" value={s.key} onChange={(e) => change({ ...s, key: e.target.value })}>
          {keys.map((k) => (
            <option key={k}>{k}</option>
          ))}
        </select>
      )}
      {(s.kind === 'click' || s.kind === 'scroll') &&
        (['x', 'y'] as const).map((key) => (
          <label key={key} className="inline">
            {key.toUpperCase()}
            <input
              type="number"
              min={0}
              max={999}
              value={s[key]}
              onChange={(e) => change({ ...s, [key]: Number(e.target.value) })}
            />
          </label>
        ))}
      {s.kind === 'scroll' && (
        <label className="inline">
          行数
          <input
            type="number"
            min={-10}
            max={10}
            value={s.delta}
            onChange={(e) => change({ ...s, delta: Number(e.target.value) })}
          />
        </label>
      )}
    </div>
  )
}
type Props = {
  bundle: string
  skills: Skill[]
  draft?: Skill
  setDraft: (s?: Skill) => void
  save: (s: Skill) => void
  remove: (id: string) => void
  run: (skill: Skill, steps: Step[]) => void
  notify: (s: string) => void
  teach: () => void
}
export function Studio({ bundle, skills, draft, setDraft, save, remove, run, notify, teach }: Props) {
  const [open, setOpen] = useState<Skill>()
  const [values, setValues] = useState<Record<string, string>>({})
  function execute(s: Skill) {
    if (!s.approved) return
    const steps = s.versions.at(-1)!
    if (params(steps).length && open !== s) {
      setValues({})
      setOpen(s)
      return
    }
    try {
      run(s, bind(steps, values))
    } catch (e) {
      notify(String(e))
    }
  }
  if (draft) return <Editor key={draft.id} {...{ draft, save, notify }} close={() => setDraft(undefined)} />
  return (
    <>
      {bundle && (
        <div className="row end">
          <button onClick={teach}>
            <MousePointer2 />
            录制示范
          </button>
          <button
            className="primary"
            disabled={!bundle}
            title={appLabel(bundle) || '请先选择并授权应用'}
            onClick={() => setDraft(newSkill('新技能', [{ kind: 'click', x: 500, y: 500 }], bundle))}
          >
            <Plus />
            新建技能
          </button>
        </div>
      )}
      {!skills.length && (
        <section className="empty">
          <BookOpen />
          <h3>暂无技能</h3>
          <button className="primary" onClick={teach}>
            <MousePointer2 />
            开始示范
          </button>
        </section>
      )}
      {skills.map((s) => (
        <section key={s.id} className="box stack">
          <div className="row split">
            <div className="row">
              <h3 title={appLabel(s.bundle)}>{s.name}</h3>
              {!s.approved && <span className="state">待审核</span>}
            </div>
            <div className="row">
              <button
                className="flat icon"
                title="导出 SKILL.md"
                onClick={() => exportCopy('skill', markdown(s)).catch((e) => notify(String(e)))}
              >
                <FileDown />
              </button>
              <button onClick={() => setDraft(s)}>
                <SquarePen />
                {s.approved ? '编辑' : '审核'}
              </button>
              {s.approved && (
                <button className="primary" onClick={() => execute(s)}>
                  <Play />
                  {open === s ? '预览步骤' : '运行'}
                </button>
              )}
              <button
                className="danger-ghost"
                title="删除技能"
                aria-label="删除技能"
                onClick={() => remove(s.id)}
              >
                <Trash2 />
              </button>
            </div>
          </div>
          {s.note && <p>{s.note}</p>}
          {s.versions.at(-1)!.map((step, i) => (
            <div className="line" key={i}>
              <b>{i + 1}</b>
              {describe(step)}
            </div>
          ))}
          {open === s &&
            params(s.versions.at(-1)!).map((key) => (
              <label key={key}>
                {key}
                <input
                  placeholder="输入参数"
                  value={values[key] || ''}
                  onChange={(e) => setValues({ ...values, [key]: e.target.value })}
                />
              </label>
            ))}
        </section>
      ))}
    </>
  )
}
export const newSkill = (name: string, steps: Step[], bundle: string, note = ''): Skill => ({
  name,
  bundle,
  versions: [steps],
  id: uid(),
  note,
  approved: false,
})
function Editor({
  draft,
  save,
  notify,
  close,
}: {
  draft: Skill
  save: (s: Skill) => void
  notify: (s: string) => void
  close: () => void
}) {
  const [name, setName] = useState(draft.name),
    [note, setNote] = useState(draft.note)
  const [steps, setSteps] = useState(draft.versions.at(-1)!)
  function change(i: number, patch: Step) {
    setSteps(steps.map((s, j) => (i === j ? patch : s)))
  }
  function move(i: number, d: number) {
    const copy = steps.slice()
    copy.splice(i + d, 0, ...copy.splice(i, 1))
    setSteps(copy)
  }
  function commit(approved: boolean) {
    try {
      const clean = validate(steps, true)
      const same = JSON.stringify(clean) === JSON.stringify(draft.versions.at(-1))
      const versions = (same ? draft.versions : [...draft.versions, clean]).slice(-30)
      save({ ...draft, name: checkText(name), versions, note, approved })
    } catch (e) {
      notify(String(e))
    }
  }
  return (
    <div className="stack">
      <div className="row split">
        <button onClick={close}>返回</button>
        <div className="row">
          {draft.versions.length > 1 && (
            <select
              aria-label="修改记录"
              defaultValue={draft.versions.length - 1}
              onChange={(e) => setSteps(draft.versions[Number(e.target.value)])}
            >
              {draft.versions.map((_, i) => (
                <option key={i} value={i}>
                  {i === draft.versions.length - 1 ? '当前步骤' : draft.versions.length - i - 1 + ' 次修改前'}
                </option>
              ))}
            </select>
          )}
          <button onClick={() => commit(false)}>保存草稿</button>
          <button className="primary" onClick={() => commit(true)}>
            <Check />
            审核并启用
          </button>
        </div>
      </div>
      <section className="box stack">
        <label>
          技能名称
          <input maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          操作说明
          <input maxLength={500} value={note} placeholder="可选" onChange={(e) => setNote(e.target.value)} />
        </label>
        <div className="row">
          目标应用<span>{appLabel(draft.bundle)}</span>
        </div>
      </section>
      {steps.map((s, i) => (
        <section key={i} className="box stack">
          <div className="row split">
            <h3>步骤 {i + 1}</h3>
            <div className="row">
              <button className="flat icon" title="上移" disabled={!i} onClick={() => move(i, -1)}>
                <ChevronUp />
              </button>
              <button
                className="flat icon"
                title="下移"
                disabled={i === steps.length - 1}
                onClick={() => move(i, 1)}
              >
                <ChevronDown />
              </button>
              <button
                className="danger-ghost"
                title="移除步骤"
                disabled={steps.length === 1}
                onClick={() => setSteps(steps.filter((_, j) => i !== j))}
              >
                <Trash2 />
              </button>
            </div>
          </div>
          <StepFields s={s} change={(next) => change(i, next)} />
        </section>
      ))}
      <button
        disabled={steps.length >= 20}
        onClick={() => setSteps([...steps, { kind: 'click', x: 500, y: 500 }])}
      >
        <Plus />
        添加步骤
      </button>
    </div>
  )
}
