"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { Columns3, List, Plus } from "lucide-react";
import { Empty, Modal, ModelMark, PageHeader, PanelHeader } from "@/components/ui";
import { dateLabel } from "@/domain/calculations";
import { projectStatuses, type Model } from "@/domain/schema";
import { useWorkspace, type ProjectStatus } from "@/state/workspace";

function ProjectDetail({ model }: { model: Model }) {
  const { state, editProject, setProjectStatus } = useWorkspace();
  const [note, setNote] = useState("");
  const [task, setTask] = useState("");
  const [stopping, setStopping] = useState(false);
  const [reason, setReason] = useState("");
  const project = state.projects[model.id];
  const status = project?.status ?? "Избранное";
  function changeStatus(value: ProjectStatus) {
    if (value === "Остановлено") { setReason(project?.reason ?? ""); setStopping(true); }
    else setProjectStatus(model.id, value);
  }
  return <section className="panel"><PanelHeader title={model.name} description={model.analog} actions={<Link className="button small" href={`/models/${model.id}`}>Карточка модели</Link>} />
    <div className="panel-pad form-stack"><label className="field"><span>Статус проекта</span><select value={status} onChange={event => changeStatus(event.target.value as ProjectStatus)}>{projectStatuses.map(item => <option key={item}>{item}</option>)}</select></label>{project?.reason && <p className="callout warning">Причина остановки: {project.reason}</p>}
      <section className="project-section"><h3>Задачи</h3><div className="task-list">{project?.tasks.map(item => <label className="check-line" key={item.id}><input type="checkbox" checked={item.done} onChange={() => editProject(model.id, value => ({ ...value, tasks: value.tasks.map(task => task.id === item.id ? { ...task, done: !task.done } : task), history: [...value.history, { text: `${item.done ? "Открыта заново" : "Выполнена"} задача «${item.text}»`, date: new Date().toISOString() }] }))} /><span className={item.done ? "done-task" : undefined}>{item.text}</span></label>)}</div><form className="inline-form" onSubmit={event => { event.preventDefault(); if (!task.trim()) return; editProject(model.id, value => ({ ...value, tasks: [...value.tasks, { id: crypto.randomUUID(), text: task.trim(), done: false }] })); setTask(""); }}><input aria-label="Новая задача" placeholder="Новая задача" maxLength={180} value={task} onChange={event => setTask(event.target.value)} /><button className="button small" disabled={!task.trim()} type="submit"><Plus size={15} />Добавить задачу</button></form></section>
      <section className="project-section"><h3>Комментарии</h3>{project?.notes.map((item, index) => <div className="project-entry" key={`${item.date}-${index}`}><p>{item.text}</p><small>{dateLabel(item.date)}</small></div>)}<form className="form-stack" onSubmit={event => { event.preventDefault(); if (!note.trim()) return; editProject(model.id, value => ({ ...value, notes: [...value.notes, { text: note.trim(), date: new Date().toISOString() }] })); setNote(""); }}><textarea aria-label="Новый комментарий" rows={2} placeholder="Краткое наблюдение или решение" maxLength={600} value={note} onChange={event => setNote(event.target.value)} /><div><button className="button small" type="submit" disabled={!note.trim()}>Сохранить комментарий</button></div></form></section>
      <section className="project-section"><h3>История изменений</h3>{project?.history.length ? [...project.history].reverse().map((item, index) => <div className="project-entry" key={`${item.date}-${index}`}><p>{item.text}</p><small>{dateLabel(item.date)}</small></div>) : <p className="muted">Изменений пока нет.</p>}</section>
    </div><Modal open={stopping} onOpenChange={setStopping} title="Остановить проект" description="Зафиксируйте причину, чтобы вернуться к решению позже."><form className="form-stack" onSubmit={event => { event.preventDefault(); if (!reason.trim()) return; setProjectStatus(model.id, "Остановлено", reason.trim()); setStopping(false); }}><label className="field"><span>Причина остановки</span><textarea rows={3} value={reason} onChange={event => setReason(event.target.value)} maxLength={500} required /></label><div className="actions"><button className="button primary" type="submit" disabled={!reason.trim()}>Остановить проект</button><button className="button" type="button" onClick={() => setStopping(false)}>Отмена</button></div></form></Modal>
  </section>;
}

export function ProjectsPage() {
  const search = useSearchParams();
  const { models, state } = useWorkspace();
  const view = search.get("view") === "board" ? "board" : "list";
  const active = search.get("model");
  const [filter, setFilter] = useState("");
  const candidates = models.filter(model => state.projects[model.id] || state.favorites.includes(model.id));
  const statusFor = (id: string) => state.projects[id]?.status ?? "Избранное";
  const items = candidates.filter(model => !filter || statusFor(model.id) === filter);
  const selected = candidates.find(model => model.id === active);
  function href(nextView: "list" | "board", id?: string | null) {
    const params = new URLSearchParams();
    if (nextView === "board") params.set("view", "board");
    if (id) params.set("model", id);
    return `/projects${params.size ? `?${params}` : ""}`;
  }
  return <div className="page-stack"><PageHeader title="Мои проекты" description="Отобранные гипотезы, задачи проверки и причины решений." actions={<Link className="button" href="/models"><Plus size={16} />Найти модель</Link>} /><div className="actions"><nav className="view-switch" aria-label="Вид проектов"><Link href={href("list", active)} aria-current={view === "list" ? "page" : undefined}><List size={16} />Таблица</Link><Link href={href("board", active)} aria-current={view === "board" ? "page" : undefined}><Columns3 size={16} />Kanban</Link></nav>{view === "list" && <select aria-label="Фильтр по статусу проекта" value={filter} onChange={event => setFilter(event.target.value)}><option value="">Все статусы</option>{projectStatuses.map(item => <option key={item}>{item}</option>)}</select>}</div>
    {view === "board" ? <div className="page-stack"><div className="scroller kanban-scroll" tabIndex={0} role="region" aria-label="Доска проектов"><div className="kanban">{projectStatuses.map(status => { const matches = candidates.filter(model => statusFor(model.id) === status); return <section className="kanban-lane" key={status}><h2>{status}<small>{matches.length}</small></h2>{matches.map(model => <Link className={`kanban-item ${active === model.id ? "active" : ""}`} href={href("board", model.id)} key={model.id}><b>{model.name}</b><small>{model.analog} · {model.market}</small></Link>)}{matches.length === 0 && <p>Пока пусто</p>}</section>; })}</div></div>{selected && <ProjectDetail key={selected.id} model={selected} />}</div> : <div className={selected ? "split-layout" : undefined}><section className="panel">{items.length ? <div className="scroller" tabIndex={0} role="region" aria-label="Таблица проектов"><table className="project-table"><thead><tr><th>Бизнес-модель</th><th>Статус</th><th>Задачи</th></tr></thead><tbody>{items.map(model => <tr key={model.id} data-selected={active === model.id}><td><Link className="model-link" href={href("list", model.id)}><ModelMark model={model} /><span><b>{model.name}</b><small>{model.analog}</small></span></Link></td><td><span className="status status-neutral">{statusFor(model.id)}</span></td><td>{state.projects[model.id]?.tasks.filter(task => task.done).length ?? 0}/{state.projects[model.id]?.tasks.length ?? 0}</td></tr>)}</tbody></table></div> : <Empty title="Нет проектов для этого статуса" message="Выберите другой статус или добавьте модель из каталога." action={<Link className="button" href="/models">К каталогу</Link>} />}</section>{selected && <ProjectDetail key={selected.id} model={selected} />}</div>}
  </div>;
}
