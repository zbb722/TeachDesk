import { useState } from 'react'
import { checkText, type Project, type Skill } from './core.ts'
import { draftFrom, type Experience } from './experience.ts'

export function Experiences({
  project,
  patch,
  convert,
}: {
  project: Project
  patch: (update: Partial<Project>) => void
  convert: (draft: Skill) => void
}) {
  const [edit, setEdit] = useState<Experience>()
  const rows = project.experiences ?? []
  if (!rows.length) return <div className="empty">暂无经验</div>
  return (
    <div className="stack">
      {rows.map((row) => {
        const draft = project.skills.find((s) => s.experienceId === row.id)
        return (
          <section className="box stack" key={row.id}>
            <div className="row split">
              <h3>
                {row.app} · {row.when}
              </h3>
              {row.misses >= 2 && <span className="state">已停用</span>}
            </div>
            {edit?.id === row.id ? (
              <form
                className="stack"
                onSubmit={(e) => {
                  e.preventDefault()
                  const how = checkText(edit.how, 140)
                  patch({
                    experiences: rows.map((item) =>
                      item.id === row.id ? { ...edit, how, wins: 0, misses: 0 } : item,
                    ),
                  })
                  setEdit(undefined)
                }}
              >
                <input
                  required
                  maxLength={140}
                  aria-label="操作经验"
                  value={edit.how}
                  onChange={(e) => setEdit({ ...edit, how: e.target.value })}
                />
                <div className="row end">
                  <button type="button" onClick={() => setEdit(undefined)}>
                    取消
                  </button>
                  <button className="primary" disabled={!edit.how.trim()}>
                    保存
                  </button>
                </div>
              </form>
            ) : (
              <>
                <p>{row.how}</p>
                <div className="row end">
                  <button className="flat" onClick={() => setEdit(row)}>
                    编辑
                  </button>
                  <button
                    className="flat"
                    onClick={() =>
                      patch({
                        experiences: rows.filter((item) => item.id !== row.id),
                        skills: project.skills.filter((s) => s.approved || s.experienceId !== row.id),
                      })
                    }
                  >
                    忘记
                  </button>
                  {!!row.steps.length && (
                    <button onClick={() => convert(draft ?? draftFrom(row))}>
                      {draft ? '查看技能' : '转为技能'}
                    </button>
                  )}
                </div>
              </>
            )}
          </section>
        )
      })}
    </div>
  )
}
