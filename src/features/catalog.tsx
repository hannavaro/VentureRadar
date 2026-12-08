"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useMemo, useState } from "react";
import { createColumnHelper, flexRender, getCoreRowModel, getSortedRowModel, useReactTable, type ColumnSizingState, type OnChangeFn, type SortingState, type VisibilityState } from "@tanstack/react-table";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ArrowUpDown, Bookmark, Columns3, Download, GitCompareArrows, PanelRightOpen, Pin, Search, SlidersHorizontal, Star, X } from "lucide-react";
import { Confidence, Empty, Modal, ModelMark, OutcomeBadge, PageHeader } from "@/components/ui";
import { ModelPreview } from "@/components/model-preview";
import { VentureScore } from "@/components/venture-score";
import { budgetLabel, classify, csvCell, dateLabel, durationLabel, finalScore, score, uniqueOpportunities } from "@/domain/calculations";
import { confidenceLabels, industries, markets, monetizations, outcomesText, type Model } from "@/domain/schema";
import { useWorkspace } from "@/state/workspace";

const column = createColumnHelper<Model>();
const defaultColumns = { valuation: false, monetization: false, confidence: false, date: false };
const columnNames: Record<string, string> = { name: "Бизнес-модель", sector: "Отрасль", market: "Рынок", monetization: "Монетизация", valuation: "Оценка аналога", score: "Venture Score", confidence: "Уверенность", budget: "Бюджет", days: "До MVP", status: "Статус", date: "Дата исследования" };
const pageSize = 10;
export function Catalog() {
  const search = useSearchParams();
  const { models: records, state, update, toggleFavorite, addFavorites, addComparison, mode } = useWorkspace();
  const models = useMemo(() => uniqueOpportunities(records), [records]);
  const marketOptions = mode === "live" ? [...new Set(records.map(model => model.market))].sort((a, b) => a.localeCompare(b, "ru")) : markets;
  const [picked, setPicked] = useState<string[]>([]);
  const [saveOpen, setSaveOpen] = useState(false);
  const [viewName, setViewName] = useState("");
  const preview = records.find(model => model.id === search.get("preview"));
  const q = search.get("q") ?? "";
  const industry = search.get("industry") ?? "";
  const market = search.get("market") ?? "";
  const status = search.get("status") ?? "";
  const monetization = search.get("payment") ?? "";
  const min = Number(search.get("min")) || 0;
  const favorites = search.get("favorites") === "1";
  const filterActive = Boolean(q || industry || market || status || monetization || min || favorites);
  const sortValue = search.get("sort") ?? "score.desc";
  const [sortColumn, sortDirection] = sortValue.split(".");
  const sorting = useMemo<SortingState>(() => [{ id: Object.hasOwn(columnNames, sortColumn) ? sortColumn : "score", desc: sortDirection !== "asc" }], [sortColumn, sortDirection]);

  function change(values: Record<string, string>, replace = false) {
    const params = new URLSearchParams(location.search);
    if (!("page" in values) && !("preview" in values)) params.delete("page");
    Object.entries(values).forEach(([key, value]) => { if (value) params.set(key, value); else params.delete(key); });
    const url = `/models${params.size ? `?${params}` : ""}`;
    if (replace) history.replaceState(null, "", url);
    else history.pushState(null, "", url);
  }

  const filtered = useMemo(() => uniqueOpportunities(records.filter(model => {
    const text = `${model.name} ${model.analog} ${model.industry} ${model.market}`.toLowerCase();
    return q.toLowerCase().trim().split(/\s+/).every(term => text.includes(term)) &&
      (!industry || model.industry === industry) && (!market || model.market === market) &&
      (!status || classify(model.checks) === status) && (!monetization || model.monetization === monetization) &&
      (!min || score(model, state.profile.weights) >= min) && (!favorites || state.favorites.includes(model.id));
  })), [records, q, industry, market, status, monetization, min, favorites, state.profile.weights, state.favorites]);

  const returnQuery = search.toString();
  const openModel = (id: string) => `/models/${id}${returnQuery ? `?${new URLSearchParams({ from: returnQuery })}` : ""}`;
  const columns = [
    column.accessor("name", { size: 252, minSize: 168, cell: ({ row }) => <Link className="model-link" href={openModel(row.original.id)}><ModelMark model={row.original} /><span><b>{row.original.name}</b><small>{row.original.analog}</small></span></Link> }),
    column.accessor("industry", { id: "sector", size: 154, minSize: 100 }),
    column.accessor("market", { size: 126, minSize: 90 }),
    column.accessor("monetization", { size: 140, minSize: 110 }),
    column.accessor(row => row.valuation ?? -1, { id: "valuation", size: 140, cell: ({ row }) => row.original.valuation === null ? "Нет данных" : `$${row.original.valuation} млн` }),
    column.accessor(row => score(row, state.profile.weights), { id: "score", size: 121, minSize: 101, cell: ({ row }) => <VentureScore model={row.original} weights={state.profile.weights} /> }),
    column.accessor(row => ({ low: 0, medium: 1, high: 2 })[row.confidence], { id: "confidence", size: 112, cell: ({ row }) => <Confidence level={row.original.confidence} /> }),
    column.accessor("budget", { size: 105, minSize: 76, cell: ({ row }) => <span className="numeric">{budgetLabel(row.original)}</span> }),
    column.accessor("days", { size: 91, minSize: 75, cell: ({ row }) => <span className="nowrap">{durationLabel(row.original)}</span> }),
    column.accessor(row => classify(row.checks), { id: "status", size: 133, minSize: 113, cell: ({ getValue }) => <OutcomeBadge outcome={getValue()} /> }),
    column.accessor("date", { size: 148, cell: ({ getValue }) => dateLabel(getValue()) }),
  ];
  const onColumnSizingChange: OnChangeFn<ColumnSizingState> = updater => update(current => ({ ...current, widths: typeof updater === "function" ? updater(current.widths) : updater }));
  const onColumnVisibilityChange: OnChangeFn<VisibilityState> = updater => update(current => ({ ...current, columns: typeof updater === "function" ? updater({ ...defaultColumns, ...current.columns }) : updater }));
  // TanStack Table tracks state through a mutable instance and handles its own memoization.
  // eslint-disable-next-line react-hooks/incompatible-library
  const table = useReactTable({ data: filtered, columns, state: { sorting, columnVisibility: { ...defaultColumns, ...state.columns }, columnSizing: state.widths }, columnResizeMode: "onChange", defaultColumn: { maxSize: 460 }, getRowId: row => row.id, manualPagination: true,
    getCoreRowModel: getCoreRowModel(), getSortedRowModel: getSortedRowModel(), onColumnSizingChange, onColumnVisibilityChange });
  const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const page = Math.max(1, Math.min(totalPages, Math.trunc(Number(search.get("page")) || 1)));
  const rows = table.getRowModel().rows.slice((page - 1) * pageSize, page * pageSize);
  const visibleIds = rows.map(row => row.id);
  const allPicked = rows.length > 0 && visibleIds.every(id => picked.includes(id));
  const togglePicked = (id: string) => setPicked(current => current.includes(id) ? current.filter(item => item !== id) : [...current, id]);

  function exportRows() {
    const list = table.getRowModel().rows.map(row => row.original);
    const header = ["Происхождение", "Бизнес-модель", "Аналог", "Отрасль", "Рынок", "Монетизация", "Условная оценка аналога USD млн", "Venture Score", "Уверенность", "Бюджет USD", "До MVP, дней", "Статус", "Дата"];
    const lines = list.map(model => [model.origin === "demo" ? "Демо" : "LIVE", model.name, model.analog, model.industry, model.market, model.monetization, model.valuation ?? "", finalScore(model, state.profile.weights) ?? "", confidenceLabels[model.confidence], model.origin === "demo" ? model.budget : model.live?.estimate?.budget.join("–") ?? "", model.origin === "demo" ? model.days : model.live?.estimate?.days.join("–") ?? "", outcomesText[classify(model.checks)], model.date]);
    const blob = new Blob(["\ufeff", [header, ...lines].map(row => row.map(csvCell).join(";")).join("\r\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `ventureradar-${mode}-models.csv`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function reset() { history.pushState(null, "", "/models"); }

  function choosePreview(id: string) {
    change({ preview: id });
    if (window.matchMedia("(max-width: 760px)").matches) window.requestAnimationFrame(() => document.getElementById("model-preview")?.scrollIntoView({ block: "start" }));
  }
  function saveView() {
    const name = viewName.trim();
    if (!name) return;
    const params = new URLSearchParams(search.toString());
    params.delete("page");
    params.delete("preview");
    update(current => ({
      ...current,
      catalogViews: [...current.catalogViews.filter(view => view.name !== name), {
        name, query: params.toString(), columns: current.columns, widths: current.widths, pinned: current.pinned,
      }],
    }));
    setSaveOpen(false);
  }

  return <div className="page-stack vr-catalog-page">
    <PageHeader title="Бизнес-модели" description="Рынки, бюджет запуска и доказательства по каждой гипотезе." actions={<div className="actions">
      <button className="button" onClick={exportRows} disabled={!filtered.length}><Download size={16} />Экспорт CSV</button>
      {mode === "live" && <><Link className="button" prefetch={false} download href="/api/live/export/catalog/xlsx">Каталог XLSX</Link>
        <Link className="button" prefetch={false} download href="/api/live/export/catalog/json">Каталог JSON</Link></>}
    </div>}/>
    <div className="catalog-layout" data-preview={Boolean(preview)}>
    <section className="panel catalog">
      <div className="vr-catalog-views"><div role="group" aria-label="Срезы каталога">
        <button type="button" aria-pressed={!favorites && !status} onClick={() => change({ favorites: "", status: "" })}>Все модели <span>{models.length}</span></button>
        <button type="button" aria-pressed={!favorites && status === "passed"} onClick={() => change({ favorites: "", status: "passed" })}>Прошли отбор</button>
        <button type="button" aria-pressed={!favorites && status === "review"} onClick={() => change({ favorites: "", status: "review" })}>На проверке</button>
        <button type="button" aria-pressed={favorites} onClick={() => change({ favorites: "1", status: "" })}><Star size={15}/> Избранное</button>
      </div><span aria-live="polite">В выборке <b>{filtered.length}</b></span></div>
      <div className="catalog-toolbar"><div className="search-field"><Search size={16} aria-hidden="true" /><input type="search" aria-label="Поиск по бизнес-моделям" placeholder="Поиск по названию или аналогу" value={q} onChange={event => change({ q: event.target.value }, true)} /></div>
        <details className="menu-details"><summary className="button"><SlidersHorizontal size={16} />Фильтры{filterActive && <span className="filter-dot" aria-label="Активны" />}</summary><div className="dropdown form-stack">
          <label className="field"><span>Отрасль</span><select value={industry} onChange={event => change({ industry: event.target.value })}><option value="">Все отрасли</option>{industries.map(item => <option key={item}>{item}</option>)}</select></label>
          <label className="field"><span>Рынок</span><select value={market} onChange={event => change({ market: event.target.value })}><option value="">Все рынки</option>{marketOptions.map(item => <option key={item}>{item}</option>)}</select></label>
          <label className="field"><span>Статус отбора</span><select value={status} onChange={event => change({ status: event.target.value })}><option value="">Все статусы</option>{Object.entries(outcomesText).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
          <label className="field"><span>Монетизация</span><select value={monetization} onChange={event => change({ payment: event.target.value })}><option value="">Любая</option>{monetizations.map(item => <option key={item}>{item}</option>)}</select></label>
          <label className="field"><span>Venture Score от</span><input type="number" min="0" max="100" value={min || ""} placeholder="0" onChange={event => change({ min: event.target.value ? String(Math.min(100, Math.max(0, Number(event.target.value)))) : "" }, true)} /></label>
          <label className="check-line"><input type="checkbox" checked={favorites} onChange={event => change({ favorites: event.target.checked ? "1" : "" })} />Только избранное</label>
          <button className="button small" onClick={reset}>Сбросить фильтры</button>
        </div></details>
        <details className="menu-details table-options"><summary className="button"><Columns3 size={16} />Столбцы</summary><div className="dropdown options-list"><label className="check-line"><input type="checkbox" checked={state.pinned} onChange={event => update(current => ({ ...current, pinned: event.target.checked }))} /><Pin size={14} />Закрепить модель</label>{table.getAllLeafColumns().filter(item => item.id !== "name").map(item => <label key={item.id} className="check-line"><input type="checkbox" checked={item.getIsVisible()} onChange={item.getToggleVisibilityHandler()} />{columnNames[item.id]}</label>)}<button className="button small" onClick={() => update(current => ({ ...current, columns: {}, widths: {}, pinned: false }))}>Сбросить столбцы</button></div></details>
        <details className="menu-details saved-views"><summary className="button"><Bookmark size={16}/>Виды</summary><div className="dropdown form-stack" aria-label="Сохранённые представления">
          {state.catalogViews.map(view => <div className="saved-view" key={view.name}><button className="button small" type="button" onClick={event => {
            update(current => ({ ...current, columns: view.columns, widths: view.widths, pinned: view.pinned }));
            history.pushState(null, "", view.query ? `/models?${new URLSearchParams(view.query)}` : "/models");
            event.currentTarget.closest("details")?.removeAttribute("open");
          }}>{view.name}</button><button type="button" className="icon-button" aria-label={`Удалить вид «${view.name}»`} onClick={() => update(current => ({ ...current, catalogViews: current.catalogViews.filter(item => item.name !== view.name) }))}><X size={15}/></button></div>)}
          <button type="button" className="button small" onClick={event => { event.currentTarget.closest("details")?.removeAttribute("open"); setViewName(""); setSaveOpen(true); }}>Сохранить текущий вид</button>
        </div></details>
        <label className="mobile-sort"><span className="sr-only">Сортировка</span><select value={sortValue} onChange={event => change({ sort: event.target.value })}>{Object.entries(columnNames).flatMap(([id, label]) => [<option key={`${id}.desc`} value={`${id}.desc`}>{label} ↓</option>, <option key={`${id}.asc`} value={`${id}.asc`}>{label} ↑</option>])}</select></label>
      </div>
      {filterActive && <div className="active-filters"><span>{[industry, market, status in outcomesText ? outcomesText[status as keyof typeof outcomesText] : "", monetization, min ? `Score ≥ ${min}` : "", favorites ? "Избранное" : ""].filter(Boolean).join(" · ") || "Поиск по каталогу"}</span><button className="icon-button" aria-label="Очистить фильтры" onClick={reset}><X size={15} /></button></div>}
      {picked.length > 0 && <div className="bulk"><strong>Выбрано: {picked.length}</strong><button className="button small" onClick={() => addFavorites(picked)}><Star size={15} />В избранное</button><button className="button small" onClick={() => addComparison(picked)} disabled={picked.length > 4}><GitCompareArrows size={15} />Сравнить</button>{state.comparison.length > 0 && <Link className="text-link" href="/compare">К сравнению</Link>}<button className="icon-button" onClick={() => setPicked([])} aria-label="Снять выбор"><X size={16} /></button></div>}
      {rows.length ? <>
        <div className="scroller catalog-table" tabIndex={0} role="region" aria-label="Таблица бизнес-моделей"><table style={{ width: Math.max(0, table.getTotalSize() + 116) }}><thead>{table.getHeaderGroups().map(group => <tr key={group.id}><th className={state.pinned ? "pinned pinned-check" : undefined}><input type="checkbox" aria-label="Выбрать все модели на странице" checked={allPicked} onChange={() => setPicked(current => allPicked ? current.filter(id => !visibleIds.includes(id)) : [...new Set([...current, ...visibleIds])])} /></th>{group.headers.map(header => {
          const id = header.column.id;
          const direction = sorting[0].id === id ? sorting[0].desc ? "descending" : "ascending" : undefined;
          const SortIcon = direction === "descending" ? ArrowDown : direction === "ascending" ? ArrowUp : ArrowUpDown;
          return <th key={header.id} data-column={id} style={{ width: header.getSize() }} className={state.pinned && id === "name" ? "pinned pinned-name" : undefined} aria-sort={direction}><button className="sort-button" onClick={() => change({ sort: `${id}.${direction === "descending" ? "asc" : "desc"}` })}>{columnNames[id]}<SortIcon size={12} /></button><button className="resize-handle" aria-label={`Ширина столбца ${columnNames[id]}`} title="Перетащите для изменения ширины или используйте стрелки" onMouseDown={header.getResizeHandler()} onTouchStart={header.getResizeHandler()} onDoubleClick={() => header.column.resetSize()} onKeyDown={event => { if (["ArrowLeft", "ArrowRight"].includes(event.key)) { event.preventDefault(); const size = header.getSize() + (event.key === "ArrowLeft" ? -12 : 12); onColumnSizingChange(current => ({ ...current, [id]: Math.min(header.column.columnDef.maxSize ?? 460, Math.max(header.column.columnDef.minSize ?? 55, size)) })); } }} /></th>;
        })}<th><span className="sr-only">Действия с моделью</span></th></tr>)}</thead><tbody>{rows.map(row => <tr key={row.id} data-selected={picked.includes(row.id)} data-previewed={preview?.id === row.id}><td className={state.pinned ? "pinned pinned-check" : undefined}><input type="checkbox" checked={picked.includes(row.id)} onChange={() => togglePicked(row.id)} aria-label={`Выбрать ${row.original.name}`} /></td>{row.getVisibleCells().map(cell => <td key={cell.id} data-column={cell.column.id} className={state.pinned && cell.column.id === "name" ? "pinned pinned-name" : undefined}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</td>)}<td><div className="catalog-row-actions"><button type="button" className="icon-button" aria-label={`Предпросмотр: ${row.original.name}`} aria-pressed={preview?.id === row.id} onClick={() => choosePreview(preview?.id === row.id ? "" : row.id)}><PanelRightOpen size={16}/></button><button className="icon-button" aria-label={`Избранное: ${row.original.name}`} aria-pressed={state.favorites.includes(row.id)} onClick={() => toggleFavorite(row.id)}><Star size={16} fill={state.favorites.includes(row.id) ? "currentColor" : "none"}/></button></div></td></tr>)}</tbody></table></div>
        <div className="mobile-catalog">{rows.map(({ original: model }) => <article key={model.id} className="mobile-model"><div className="mobile-model-head"><Link className="model-link" href={openModel(model.id)}><ModelMark model={model}/><span><b>{model.name}</b><small>{model.analog} · {model.industry}</small></span></Link><button className="icon-button" aria-label={`Предпросмотр: ${model.name}`} aria-pressed={preview?.id === model.id} onClick={() => choosePreview(preview?.id === model.id ? "" : model.id)}><PanelRightOpen size={16}/></button><button className="icon-button" aria-label={`Избранное: ${model.name}`} aria-pressed={state.favorites.includes(model.id)} onClick={() => toggleFavorite(model.id)}><Star size={17} fill={state.favorites.includes(model.id) ? "currentColor" : "none"}/></button></div><div className="mobile-model-meta"><OutcomeBadge outcome={classify(model.checks)}/><VentureScore model={model} weights={state.profile.weights}/><span>{budgetLabel(model)} · {durationLabel(model)}</span></div><label className="check-line"><input type="checkbox" checked={picked.includes(model.id)} onChange={() => togglePicked(model.id)}/>Выбрать</label></article>)}</div>
      </> : <Empty title="Модели не найдены" message="Попробуйте другой запрос или снимите часть фильтров." action={<button className="button" onClick={reset}>Сбросить фильтры</button>} />}
      <footer className="panel-foot pagination"><span aria-live="polite">{filtered.length ? `${(page - 1) * pageSize + 1}–${Math.min(filtered.length, page * pageSize)} из ${filtered.length}` : "0 моделей"}</span><div className="actions"><button className="icon-button" aria-label="Предыдущая страница" onClick={() => change({ page: String(page - 1) })} disabled={page === 1}><ArrowLeft size={17} /></button><span>Страница {page} из {totalPages}</span><button className="icon-button" aria-label="Следующая страница" onClick={() => change({ page: String(page + 1) })} disabled={page === totalPages}><ArrowRight size={17} /></button></div></footer>
    </section>{preview && <ModelPreview model={preview} href={openModel(preview.id)} onClose={() => change({ preview: "" })}/>}</div>
    <Modal open={saveOpen} onOpenChange={setSaveOpen} title="Сохранить представление" initialFocus="#catalog-view-name">
      <form className="form-stack" onSubmit={event => { event.preventDefault(); saveView(); }}><label className="field"><span>Название представления</span><input id="catalog-view-name" value={viewName} maxLength={70} required onChange={event => setViewName(event.target.value)}/></label>
      {state.catalogViews.some(view => view.name === viewName.trim()) && <p className="muted">Представление с этим названием будет обновлено.</p>}<button type="submit" className="button primary" disabled={!viewName.trim()}>Сохранить</button></form>
    </Modal>
  </div>;
}
