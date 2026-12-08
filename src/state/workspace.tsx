"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { z } from "zod";
import { toast } from "sonner";
import { defaultProfile } from "@/data/demo";
import { liveSnapshot, type Snapshot } from "@/data/gateway";
import { liveRequest } from "@/data/live-client";
import { jobSchema, outcomes, projectStatuses, researchSchema, weightsSchema, type Job, type Outcome, type ResearchInput } from "@/domain/schema";
import { advanceJob, currentElapsed, isActive, selectResearchModels } from "@/domain/research";
import type { FinanceInput } from "@/domain/calculations";

const profileSchema = z.object({ budget: z.number().min(0), team: z.number().int().min(1), skills: z.string(), launch: z.string(), search: z.string(), industries: z.string(), monetization: z.string(), risk: z.string(), strict: z.boolean(), excludeCis: z.boolean(), researchMode: z.enum(["quick", "deep"]), weights: weightsSchema.refine(items => items.reduce((a, b) => a + b, 0) === 100) });
const logEntry = z.object({ text: z.string(), date: z.string() });
const projectSchema = z.object({ status: z.enum(projectStatuses), notes: z.array(logEntry), history: z.array(logEntry), tasks: z.array(z.object({ id: z.string(), text: z.string(), done: z.boolean() })), reason: z.string() });
const stateSchema = z.object({
  profile: profileSchema, profilePresets: z.array(z.object({ name: z.string(), profile: profileSchema })), favorites: z.array(z.string()), comparison: z.array(z.string()).max(4),
  projects: z.record(z.string(), projectSchema), checks: z.record(z.string(), z.record(z.string(), z.object({ result: z.enum(outcomes), explanation: z.string(), date: z.string() }))),
  jobs: z.array(jobSchema), plan: z.record(z.string(), z.array(z.string())), analysisModel: z.string().default(""),
  finance: z.record(z.string(), z.object({ price: z.number(), customers: z.number(), fixed: z.number(), variable: z.number(), cac: z.number(),
    capital: z.number(), monthlyChurn: z.number().min(0).max(100).optional() })),
  collapsed: z.boolean(), columns: z.record(z.string(), z.boolean()), widths: z.record(z.string(), z.number()), pinned: z.boolean(),
  catalogViews: z.array(z.object({
    name: z.string().min(1), query: z.string(),
    columns: z.record(z.string(), z.boolean()).default({}), widths: z.record(z.string(), z.number()).default({}), pinned: z.boolean().default(false),
  })).default([]),
});

type State = z.infer<typeof stateSchema>;
export type Profile = State["profile"];
export type ProjectStatus = typeof projectStatuses[number];
const workspaceSchema = z.object({
  version: z.number().int().nonnegative(),
  data: stateSchema.pick({ favorites: true, comparison: true, projects: true, plan: true, finance: true })
    .extend({ weights: weightsSchema }),
});

function workspaceData(state: State) {
  const { favorites, projects, plan, comparison, finance, profile } = state;
  return { favorites, comparison, projects, plan, finance, weights: profile.weights };
}

const entry = (text: string) => ({ text, date: new Date().toISOString() });
const freshProject = (): State["projects"][string] => ({ status: "Избранное", notes: [], tasks: [], history: [], reason: "" });

function initialState(snapshot: Snapshot): State {
  const demo = snapshot.origin === "demo";
  return { profile: defaultProfile, profilePresets: [], favorites: demo ? ["vr-001"] : [], comparison: [],
    projects: demo ? { "vr-001": { ...freshProject(), status: "Запланирована проверка", history: [{ text: "Запланирована проверка", date: "2026-11-30T12:00:00Z" }], tasks: [{ id: "seed-task", text: "Найти пять собеседников для интервью", done: false }] }, "vr-003": freshProject() } : {},
    checks: {}, jobs: snapshot.jobs, plan: {}, finance: {}, analysisModel: "", collapsed: false, columns: {}, widths: {}, pinned: false, catalogViews: [] };
}

function load(saved: string | null, fallback: State): State {
  try {
    const parsed = stateSchema.safeParse({ ...fallback, ...JSON.parse(saved ?? "{}") });
    return parsed.success ? parsed.data : fallback;
  } catch { return fallback; }
}

function useWorkspaceState(snapshot: Snapshot, liveAvailable: boolean, guest: boolean) {
  const { origin: mode } = snapshot;
  const storeKey = `ventureradar.${mode}.workspace.v1`;
  const [results, setResults] = useState(snapshot);
  const [connectionError, setConnectionError] = useState(false);
  const [state, setState] = useState(() => initialState(snapshot));
  const [ready, setReady] = useState(false);
  const [now, setNow] = useState(0);
  const lastState = useRef(state);
  const storeReady = useRef(false);
  const snapshotVersion = useRef(0);
  const workspaceVersion = useRef<number | null>(null);
  const workspaceWrites = useRef(Promise.resolve());
  const persistWorkspace = useCallback((data: ReturnType<typeof workspaceData>) => {
    workspaceWrites.current = workspaceWrites.current.then(async () => {
      if (workspaceVersion.current === null) return;
      const saved = await liveRequest<{version: number}>("workspace", { version: workspaceVersion.current, data });
      workspaceVersion.current = saved.version;
    }).catch(error => {
      workspaceVersion.current = null;
      toast.error(error instanceof Error ? error.message : "Серверное сохранение недоступно.", { id: "workspace-save" });
    });
  }, []);
  const update = useCallback((change: (current: State) => State, sync = true) => {
    const previous = lastState.current;
    const next = change(previous);
    if (previous === next) return;
    lastState.current = next;
    setState(next);
    if (!storeReady.current) return;
    try { localStorage.setItem(storeKey, JSON.stringify(mode === "live" ? { ...next, jobs: [], checks: {} } : next)); }
    catch { toast.error("Изменения действуют до закрытия страницы", { id: "storage-error" }); }
    if (mode === "live" && sync && workspaceVersion.current !== null
      && (previous.favorites !== next.favorites || previous.comparison !== next.comparison
      || previous.projects !== next.projects || previous.plan !== next.plan || previous.finance !== next.finance
      || previous.profile.weights !== next.profile.weights)) persistWorkspace(workspaceData(next));
  }, [mode, persistWorkspace, storeKey]);

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(async () => {
      try { update(fallback => {
        const saved = load(localStorage.getItem(storeKey), fallback);
        return mode === "live" ? { ...saved, jobs: fallback.jobs, checks: {} } : saved;
      }); }
      catch { toast.error("Хранилище браузера недоступно"); }
      if (mode === "live") {
        try {
          const remote = workspaceSchema.parse(await liveRequest<unknown>("workspace"));
          if (!active) return;
          workspaceVersion.current = remote.version;
          if (remote.version) {
            const { weights, ...data } = remote.data;
            update(current => ({ ...current, ...data, profile: { ...current.profile, weights } }), false);
          } else {
            const local = workspaceData(lastState.current);
            if (JSON.stringify(local) !== JSON.stringify(remote.data)) persistWorkspace(local);
          }
        } catch { if (active) toast.error("Серверное рабочее пространство сейчас недоступно.", { id: "workspace-load" }); }
      }
      if (!active) return;
      setNow(Date.now());
      storeReady.current = true;
      setReady(true);
    }, 0);
    return () => { active = false; window.clearTimeout(timer); };
  }, [mode, persistWorkspace, storeKey, update]);

  const refresh = useCallback(async () => {
    const version = ++snapshotVersion.current;
    try {
      const current = liveSnapshot.parse(await liveRequest<unknown>("snapshot"));
      if (version !== snapshotVersion.current) return;
      setResults(current);
      update(state => ({ ...state, jobs: current.jobs }));
      setConnectionError(false);
    } catch { if (version === snapshotVersion.current) setConnectionError(true); }
  }, [update]);

  useEffect(() => {
    if (!ready || mode !== "live") return;
    if (guest && snapshot.models.length > 0) return;
    const first = window.setTimeout(() => { void refresh(); }, 0);
    return () => window.clearTimeout(first);
  }, [guest, mode, ready, refresh, snapshot.models.length]);

  useEffect(() => {
    if (!ready || mode !== "live") return;
    const interval = window.setInterval(() => {
      if (document.hidden) return;
      if (!guest || lastState.current.jobs.some(isActive) || ["/radar", "/history"].includes(window.location.pathname)) void refresh();
    }, guest ? 12_000 : 3000);
    return () => window.clearInterval(interval);
  }, [guest, mode, ready, refresh]);

  const models = useMemo(() => results.models.map(model => {
    const overrides = state.checks[model.id];
    return overrides ? { ...model, checks: model.checks.map(check => ({ ...check, ...overrides[check.index] })) } : model;
  }), [results.models, state.checks]);

  const active = state.jobs.some(isActive);
  useEffect(() => {
    if (!ready || !active || mode === "live") return;
    const tick = () => {
      const time = Date.now();
      setNow(time);
      update(current => {
        const jobs = current.jobs.map(job => advanceJob(job, time, models));
        if (jobs.every((job, i) => job === current.jobs[i])) return current;
        return { ...current, jobs };
      });
    };
    const timer = window.setInterval(tick, 250);
    return () => window.clearInterval(timer);
  }, [active, ready, models, mode, update]);

  function toggleFavorite(id: string) {
    const exists = lastState.current.favorites.includes(id);
    update(current => ({ ...current, favorites: exists ? current.favorites.filter(item => item !== id) : [...current.favorites, id] }));
    toast.success(exists ? "Удалено из избранного" : "Добавлено в избранное");
  }

  function addFavorites(ids: string[]) {
    update(current => ({ ...current, favorites: [...new Set([...current.favorites, ...ids])] }));
    toast.success("Добавлено в избранное");
  }

  function addComparison(ids: string[], toggle = false) {
    const previous = lastState.current.comparison;
    const items = toggle && previous.includes(ids[0]) ? previous.filter(id => id !== ids[0]) : [...new Set([...previous, ...ids])];
    if (items.length > 4) { toast.error("Для сравнения можно выбрать до четырёх моделей"); return; }
    update(current => ({ ...current, comparison: items }));
    toast.success(items.length < previous.length ? "Убрано из сравнения" : "Добавлено к сравнению");
  }

  function setProjectStatus(id: string, status: ProjectStatus, reason = "") {
    update(current => {
      const project = current.projects[id] ?? freshProject();
      return { ...current, projects: { ...current.projects, [id]: { ...project, status,
        reason: status === "Остановлено" ? reason : project.reason,
        history: [...project.history, entry(status === "Остановлено" ? `${status} · ${reason}` : status)] } } };
    });
    toast.success("Статус проекта сохранён");
  }

  function editProject(id: string, change: (project: State["projects"][string]) => State["projects"][string]) {
    update(current => ({ ...current, projects: { ...current.projects, [id]: change(current.projects[id] ?? freshProject()) } }));
  }

  async function revise(id: string, index: number, result: Outcome, explanation: string, sourceIds: string[] = []) {
    if (mode === "live") {
      try {
        await liveRequest(`models/${id}/checks/${index}`, { result, explanation, sourceIds });
        await refresh();
        toast.success("Решение обновлено");
        return true;
      } catch (error) { toast.error(error instanceof Error ? error.message : "Решение не сохранено"); return false; }
    }
    update(current => ({ ...current, checks: { ...current.checks, [id]: { ...current.checks[id], [index]: { result, explanation, date: new Date().toISOString() } } } }));
    toast.success("Решение обновлено");
    return true;
  }

  async function createJob(input: ResearchInput, targetModelId?: string, criterion?: number,
      provider?: "openai" | "codex-mcp", model?: string, confirmExpensive?: boolean, replayFromId?: string) {
    const query = researchSchema.parse(input);
    if (mode === "live") {
      try {
        const profile = lastState.current;
        const job = jobSchema.parse(await liveRequest<unknown>("jobs", {
            query: { ...query, excludeCis: true }, provider, model, confirmExpensive, replayFromId,
          weights: profile.profile.weights, targetModelId, criterion,
          ownerBudget: Math.trunc(profile.profile.budget), ownerTeam: Math.trunc(profile.profile.team),
        }, crypto.randomUUID()));
        update(current => ({ ...current, jobs: [job, ...current.jobs.filter(item => item.id !== job.id)] }));
        void refresh();
        toast.success("Исследование поставлено в очередь");
        return job.id;
      } catch (error) { toast.error(error instanceof Error ? error.message : "Запуск не удался"); return undefined; }
    }
    const selection = targetModelId ? models.filter(model => model.id === targetModelId) : selectResearchModels(models, query, lastState.current.profile.weights);
    const time = Date.now();
    const job: Job = { origin: "demo", id: crypto.randomUUID(), query, date: new Date(time).toISOString(), status: "queued", elapsed: 0, started: time,
      resultIds: selection.map(model => model.id), found: selection.length, targetModelId };
    setNow(time);
    update(current => ({ ...current, jobs: [job, ...current.jobs] }));
    toast.success("Демонстрационное исследование запущено");
    return job.id;
  }

  async function changeJob(id: string, action: "pause" | "resume" | "cancel") {
    if (mode === "live") {
      try { await liveRequest(`jobs/${id}/actions/${action}`, {}); await refresh(); }
      catch (error) { toast.error(error instanceof Error ? error.message : "Сбой обновления исследования"); }
      return;
    }
    const time = Date.now();
    setNow(time);
    update(current => ({ ...current, jobs: current.jobs.map(job => {
      if (job.id !== id) return job;
      if (action === "resume" && job.status === "paused") return { ...job, status: "running", started: time };
      if (isActive(job) || job.status === "paused") {
        return { ...job, elapsed: currentElapsed(job, time), status: action === "pause" ? "paused" : "cancelled", started: null };
      }
      return job;
    }) }));
  }

  return { state, update, models, sources: results.sources, mode, liveAvailable, guest, connectionError, now, ready, toggleFavorite, addFavorites, addComparison, setProjectStatus, editProject, revise, createJob, changeJob,
    setFinance(id: string, finance: FinanceInput) { update(current => ({ ...current, finance: { ...current.finance, [id]: finance } })); },
    togglePlan(id: string, task: string) {
      update(current => {
        const tasks = current.plan[id] ?? [];
        return { ...current, plan: { ...current.plan, [id]: tasks.includes(task) ? tasks.filter(item => item !== task) : [...tasks, task] } };
      });
    },
  };
}

const WorkspaceContext = createContext<ReturnType<typeof useWorkspaceState> | null>(null);

export function WorkspaceProvider({ snapshot, liveAvailable, guest = false, children }: { snapshot: Snapshot; liveAvailable: boolean; guest?: boolean; children: ReactNode }) {
  const workspace = useWorkspaceState(snapshot, liveAvailable, guest);
  return <WorkspaceContext.Provider value={workspace}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace() {
  const workspace = useContext(WorkspaceContext);
  if (!workspace) throw new Error("WorkspaceProvider is required");
  return workspace;
}
