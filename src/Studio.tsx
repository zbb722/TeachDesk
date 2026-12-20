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
  Sparkles,
} from 'lucide-react'
import {
  MAX_SKILL_STEPS,
  bind,
  params,
  checkText,
  validate,
  uid,
  keys,
  type Skill,
  type Step,
} from './core.ts'
import {
  describeSemanticStep,
  detectParamCandidates,
  ensureSemanticSteps,
  skillApplications,
  stepTechnicalSummary,
  type SemanticStep,
} from './skill.ts'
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
          if (kind === 'switch') change({ kind, app: '' })
          if (kind === 'click') change({ kind, x: 500, y: 500 })
          if (kind === 'key') change({ kind, key: 'tab' })
          if (kind === 'scroll') change({ kind, x: 500, y: 500, delta: -3 })
        }}
      >
        <option value="click">坐标点击</option>
        {(!windowsHost || s.kind === 'button') && <option value="button">按名称点击</option>}
        <option value="switch">切换应用</option>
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
      {s.kind === 'switch' && (
        <input
          aria-label="目标应用"
          maxLength={100}
          placeholder="应用名称或标识"
          value={s.app}
          onChange={(e) => change({ ...s, app: e.target.value })}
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
  teach: (fuseInto?: Skill) => void
}

export function Studio({ bundle, skills, draft, setDraft, save, remove, run, notify, teach }: Props) {
  const [open, setOpen] = useState<Skill>()
  const [values, setValues] = useState<Record<string, string>>({})
  const [expanded, setExpanded] = useState<string>()
  const [showTech, setShowTech] = useState<Record<string, boolean>>({})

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
          <button onClick={() => teach()}>
            <MousePointer2 />
            录制示范
          </button>
          <button
            className="primary"
            disabled={!bundle}
            title={bundle === '*' ? '全局可用' : appLabel(bundle)}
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
          <button className="primary" onClick={() => teach()}>
            <MousePointer2 />
            开始示范
          </button>
        </section>
      )}
      {skills.map((s) => {
        const semantic = ensureSemanticSteps(s, s.versions.length - 1, appLabel)
        const apps = skillApplications(s)
        const techOpen = !!showTech[s.id]
        return (
          <section key={s.id} className="box stack">
            <div className="row split">
              <div className="row">
                <h3 title={s.bundle === '*' ? '全局可用' : appLabel(s.bundle)}>{s.name}</h3>
                <span className="skill-badge">
                  {s.bundle === '*'
                    ? apps.length
                      ? apps.map(appLabel).slice(0, 2).join(' · ')
                      : '全局'
                    : appLabel(s.bundle)}
                </span>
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
                <button className="flat" title="通过新示范更新此技能" onClick={() => teach(s)}>
                  <Sparkles />
                  补充示范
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
            {semantic.slice(0, expanded === s.id || techOpen ? semantic.length : 5).map((item, i) => (
              <div className="line" key={item.id || i}>
                <b>{i + 1}</b>
                <span className="grow">
                  {item.intent}
                  {item.verifyButton && ' → 核对「' + item.verifyButton + '」'}
                </span>
                {techOpen && (
                  <span className="step-tech">{stepTechnicalSummary(item.step, item.target)}</span>
                )}
              </div>
            ))}
            {semantic.length > 5 && !techOpen && (
              <button
                className="quiet-link"
                onClick={() => setExpanded(expanded === s.id ? undefined : s.id)}
              >
                {expanded === s.id ? '收起步骤' : '展开全部 ' + semantic.length + ' 步'}
              </button>
            )}
            <div className="row split">
              <button
                className="quiet-link"
                onClick={() => setShowTech((cur) => ({ ...cur, [s.id]: !cur[s.id] }))}
              >
                {techOpen ? '隐藏技术细节' : '查看技术细节'}
              </button>
              {s.versions.length > 1 && <span className="step-tech">已保存 {s.versions.length} 次修改</span>}
            </div>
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
        )
      })}
    </>
  )
}

export const newSkill = (
  name: string,
  steps: Step[],
  bundle: string,
  note = '',
  semanticSteps?: SemanticStep[],
): Skill => {
  const apps = skillApplications({ id: '', name, bundle, note, versions: [steps], approved: false }, steps)
  const resolvedSemantic: SemanticStep[] =
    semanticSteps && semanticSteps.length === steps.length
      ? semanticSteps
      : steps.map((step, idx) => ({
          id: `step-${idx + 1}`,
          intent: describeSemanticStep(step, undefined, appLabel),
          step,
          confidence: step.kind === 'button' || step.kind === 'switch' ? 'high' : 'medium',
          status: 'kept',
        }))
  return {
    name,
    bundle,
    versions: [steps],
    id: uid(),
    note,
    approved: false,
    schemaVersion: 2,
    scope: bundle === '*' ? 'global' : 'window',
    applications: apps,
    semanticSteps: resolvedSemantic,
  }
}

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
  const [name, setName] = useState(draft.name)
  const [note, setNote] = useState(draft.note)
  const [items, setItems] = useState<SemanticStep[]>(() =>
    ensureSemanticSteps(draft, draft.versions.length - 1, appLabel),
  )

  const candidates = detectParamCandidates(items.map((x) => x.step))

  function updateStep(i: number, next: Step) {
    setItems((cur) =>
      cur.map((item, j) => {
        if (i !== j) return item
        return {
          ...item,
          step: next,
          // An old label or locator must not describe a newly edited action.
          target: undefined,
          expected: undefined,
          verifyButton: undefined,
          confidence: undefined,
          reason: undefined,
          manualDescription: false,
          status: 'kept',
          intent: describeSemanticStep(next, undefined, appLabel),
        }
      }),
    )
  }

  function updateIntent(i: number, intent: string) {
    setItems((cur) => cur.map((item, j) => (i === j ? { ...item, intent, manualDescription: true } : item)))
  }

  function move(i: number, d: number) {
    setItems((cur) => {
      const copy = cur.slice()
      copy.splice(i + d, 0, ...copy.splice(i, 1))
      return copy
    })
  }

  function commit(approved: boolean) {
    try {
      const activeItems = items.filter((item) => !item.disabled)
      if (activeItems.some((item) => item.target?.role === 'drag'))
        throw Error('拖动暂不支持自动回放，请删除或替换该步骤')
      if (
        draft.bundle !== '*' &&
        activeItems.some(({ step }) => step.kind === 'switch' && step.app !== draft.bundle)
      )
        throw Error('单应用技能不能切换到其他应用')
      if (!activeItems.length) throw Error('至少保留 1 个启用步骤')
      const clean = validate(
        activeItems.map((x) => x.step),
        true,
      )
      const same = JSON.stringify(clean) === JSON.stringify(draft.versions.at(-1))
      const versions = (same ? draft.versions : [...draft.versions, clean]).slice(-30)
      const semanticSteps: SemanticStep[] = activeItems.map((item, idx) => ({
        ...item,
        step: clean[idx],
        verifyButton: item.verifyButton?.trim() ? checkText(item.verifyButton, 80) : undefined,
        intent:
          item.manualDescription && item.intent.trim()
            ? checkText(item.intent, 120)
            : describeSemanticStep(clean[idx], item.target, appLabel),
        status: 'kept',
      }))
      const applications = skillApplications({ ...draft, versions }, clean)
      save({
        ...draft,
        schemaVersion: 2,
        name: checkText(name),
        versions,
        note,
        approved,
        applications,
        semanticSteps,
      })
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
              onChange={(e) => {
                const idx = Number(e.target.value)
                setItems(ensureSemanticSteps(draft, idx, appLabel))
              }}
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
          目标应用<span>{draft.bundle === '*' ? '全局可用' : appLabel(draft.bundle)}</span>
        </div>
      </section>
      {items.map((item, i) => {
        const paramHint = candidates.find((c) => c.stepIndex === i)
        return (
          <section key={item.id || i} className={'box stack' + (item.disabled ? ' step-muted' : '')}>
            <div className="row split">
              <div className="row">
                <h3>步骤 {i + 1}</h3>
                {item.status === 'suspect' && <span className="state">需复核</span>}
                {item.disabled && <span className="skill-badge">已跳过</span>}
              </div>
              <div className="row">
                <button
                  className="flat"
                  onClick={() =>
                    setItems((cur) => cur.map((x, j) => (i === j ? { ...x, disabled: !x.disabled } : x)))
                  }
                >
                  {item.disabled ? '启用' : '跳过'}
                </button>
                <button className="flat icon" title="上移" disabled={!i} onClick={() => move(i, -1)}>
                  <ChevronUp />
                </button>
                <button
                  className="flat icon"
                  title="下移"
                  disabled={i === items.length - 1}
                  onClick={() => move(i, 1)}
                >
                  <ChevronDown />
                </button>
                <button
                  className="danger-ghost"
                  title="移除步骤"
                  disabled={items.length === 1}
                  onClick={() => setItems(items.filter((_, j) => i !== j))}
                >
                  <Trash2 />
                </button>
              </div>
            </div>
            <input
              aria-label={`步骤 ${i + 1} 说明`}
              maxLength={120}
              placeholder="用自然语言描述这一步做什么"
              value={item.intent}
              onChange={(e) => updateIntent(i, e.target.value)}
            />
            {item.reason && <p className="step-tech">{item.reason}</p>}
            <details open={!draft.approved || item.step.kind === 'type' || item.manualDescription}>
              <summary>
                {item.step.kind === 'type' ? '输入文字' : stepTechnicalSummary(item.step, item.target)}
              </summary>
              <StepFields s={item.step} change={(next) => updateStep(i, next)} />
              {(!windowsHost || item.verifyButton) && (
                <label>
                  执行后检查
                  <input
                    aria-label="结果控件名称"
                    maxLength={80}
                    placeholder="应出现的按钮或链接名称（可选）"
                    value={item.verifyButton ?? ''}
                    onChange={(e) =>
                      setItems((cur) =>
                        cur.map((x, j) => (i === j ? { ...x, verifyButton: e.target.value } : x)),
                      )
                    }
                  />
                </label>
              )}
            </details>
            {paramHint && (
              <div className="row">
                <button
                  type="button"
                  className="quiet-link"
                  onClick={() => updateStep(i, { kind: 'type', text: `{{${paramHint.suggestedName}}}` })}
                >
                  转为参数 {`{{${paramHint.suggestedName}}}`}
                </button>
              </div>
            )}
          </section>
        )
      })}
      <button
        disabled={items.length >= MAX_SKILL_STEPS}
        onClick={() =>
          setItems([
            ...items,
            {
              id: uid(),
              intent: '点击界面位置',
              step: { kind: 'click', x: 500, y: 500 },
              confidence: 'medium',
              status: 'kept',
            },
          ])
        }
      >
        <Plus />
        添加步骤
      </button>
    </div>
  )
}
