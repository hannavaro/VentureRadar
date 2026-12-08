"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Command } from "cmdk";
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Menu, Moon, PanelLeftClose, PanelLeftOpen, Plus, Search, Sun, X } from "lucide-react";
import { Toaster } from "sonner";
import { navigation, navItems } from "./navigation";
import { Modal } from "./ui";
import { classify } from "@/domain/calculations";
import { useWorkspace } from "@/state/workspace";

const themeKey = "ventureradar.design.theme";
const themeEvent = "ventureradar:theme";
let sessionTheme: "light" | "dark" = "light";

function getTheme() {
  try { return localStorage.getItem(themeKey) === "dark" ? "dark" : "light"; }
  catch { return sessionTheme; }
}

function subscribeTheme(notify: () => void) {
  window.addEventListener("storage", notify);
  window.addEventListener(themeEvent, notify);
  return () => {
    window.removeEventListener("storage", notify);
    window.removeEventListener(themeEvent, notify);
  };
}

const isCurrent = (path: string, href: string) => path === href || (href !== "/" && path.startsWith(`${href}/`));

export function BrandMark() {
  return <svg viewBox="0 0 36 36" width="32" height="32" aria-hidden="true" fill="none">
    <path d="M29 24.7A13 13 0 1 1 17 5m7.3 17.1A7.5 7.5 0 1 1 17 10.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/>
    <path d="m17.5 18.5 12-12M23.5 6.5h6v6" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"/>
    <circle cx="17.5" cy="18.5" r="2" fill="currentColor"/>
  </svg>;
}

export function AppShell({ children }: { children: ReactNode }) {
  const path = usePathname();
  const router = useRouter();
  const theme = useSyncExternalStore(subscribeTheme, getTheme, () => "light");
  const { state, update, models, sources, ready, mode, liveAvailable, connectionError } = useWorkspace();
  const [palette, setPalette] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [query, setQuery] = useState("");
  const openButton = useRef<HTMLButtonElement>(null);
  const mobileDialog = useRef<HTMLElement>(null);
  const pending = models.filter(model => classify(model.checks) === "review").length;
  const activeSection = navItems.find(item => isCurrent(path, item.href));
  const detail = path.startsWith("/models/");

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setDrawer(false);
        setQuery("");
        setPalette(value => !value);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    const media = window.matchMedia("(min-width: 801px)");
    const closeOnDesktop = (event: MediaQueryListEvent) => { if (event.matches) setDrawer(false); };
    media.addEventListener("change", closeOnDesktop);
    return () => media.removeEventListener("change", closeOnDesktop);
  }, []);

  useEffect(() => {
    if (!drawer) return;
    mobileDialog.current?.querySelector<HTMLButtonElement>(".app-drawer-close")?.focus();
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = previous; };
  }, [drawer]);

  function closeDrawer(restoreFocus = false) {
    setDrawer(false);
    if (restoreFocus) window.requestAnimationFrame(() => openButton.current?.focus());
  }

  function toggleTheme() {
    sessionTheme = theme === "dark" ? "light" : "dark";
    try { localStorage.setItem(themeKey, sessionTheme); } catch { /* The preference still applies for this session. */ }
    window.dispatchEvent(new Event(themeEvent));
  }

  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const matches = (content: string) => terms.every(term => content.toLowerCase().includes(term));
  const commands = [{ href: "/radar?new=1", label: "Новое исследование", icon: Plus }, ...navItems];
  function navigate(href: string) { setPalette(false); router.push(href); }
  function openSearch() { setQuery(""); setPalette(true); }

  function navLink(item: typeof navItems[number], parentActive = false) {
    const Icon = item.icon;
    const active = isCurrent(path, item.href);
    const count = item.href === "/review" ? pending : item.href === "/compare" ? state.comparison.length : 0;
    return <Link key={item.href} href={item.href} prefetch={false} title={item.label} aria-label={item.label}
      aria-current={active ? "page" : undefined} data-section-active={parentActive || undefined}
      onClick={() => closeDrawer()} className="app-nav-link">
      <Icon size={17} strokeWidth={1.7} aria-hidden="true"/><span>{item.label}</span>{count > 0 && <small aria-hidden="true">{count}</small>}
    </Link>;
  }

  return <div className="app-shell" data-app-shell data-ready={ready} data-theme={theme} data-collapsed={state.collapsed} data-drawer={drawer}>
    <a className="skip-link" href="#main-content">К содержанию</a>
    {drawer && <button className="app-scrim" tabIndex={-1} aria-label="Закрыть навигацию" onClick={() => closeDrawer(true)} />}
    <aside className="app-sidebar" id="app-sidebar" ref={mobileDialog} role={drawer ? "dialog" : undefined} aria-modal={drawer || undefined} aria-label="Навигация VentureRadar"
      onKeyDown={event => {
        if (!drawer) return;
        if (event.key === "Escape") { event.preventDefault(); closeDrawer(true); }
        if (event.key !== "Tab") return;
        const focusable = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("a[href], button:not([disabled])")).filter(node => node.getClientRects().length > 0);
        const edge = event.shiftKey ? focusable[0] : focusable.at(-1);
        if (document.activeElement === edge) { event.preventDefault(); (event.shiftKey ? focusable.at(-1) : focusable[0])?.focus(); }
      }}>
      <div className="app-brand-row">
        <Link href="/" className="app-brand" aria-label="VentureRadar, обзор" onClick={() => closeDrawer()}><BrandMark/><span>VentureRadar</span></Link>
        <button type="button" className="icon-button app-collapse" aria-label={state.collapsed ? "Развернуть меню" : "Свернуть меню"} title={state.collapsed ? "Развернуть меню" : "Свернуть меню"} onClick={() => update(current => ({ ...current, collapsed: !current.collapsed }))}>{state.collapsed ? <PanelLeftOpen size={16}/> : <PanelLeftClose size={16}/>}</button>
        <button type="button" className="icon-button app-drawer-close" aria-label="Закрыть меню" onClick={() => closeDrawer(true)}><X size={20}/></button>
      </div>
      <nav className="app-nav" aria-label="Разделы VentureRadar">
        {navigation.main.map(item => {
          const nested = item.href === "/radar" ? navigation.research : item.href === "/models" ? navigation.models : [];
          const nestedActive = nested.some(link => isCurrent(path, link.href));
          const show = expanded[item.href] ?? nestedActive;
          if (!nested.length) return navLink(item);
          const subId = `section-${item.href.slice(1)}`;
          return <div className="app-nav-group" key={item.href}><div className="app-nav-entry">
            {navLink(item, nestedActive)}
            <button type="button" className="icon-button app-nav-toggle" aria-label={`Подразделы «${item.label}»`} aria-expanded={show} aria-controls={subId}
              onClick={() => { if (state.collapsed && !drawer) update(current => ({ ...current, collapsed: false })); setExpanded(current => ({ ...current, [item.href]: !show || (state.collapsed && !drawer) })); }}>
              {show ? <ChevronDown size={14}/> : <ChevronRight size={14}/>}
            </button>
          </div><div className="app-subnav" id={subId} hidden={!show}>{nested.map(link => navLink(link))}</div></div>;
        })}
        <div className="app-nav-foot">{navigation.utility.map(item => navLink(item))}<span className="app-nav-mode"><i aria-hidden="true"/> {mode === "live" ? "LIVE · Реальные исследования" : "Учебное пространство"}</span></div>
      </nav>
    </aside>
    <div className="app-content" inert={drawer}>
      <header className="app-toolbar">
        <div className={`app-location${detail ? " app-location-detail" : ""}`}><button type="button" ref={openButton} className="icon-button app-menu" aria-label="Открыть меню" aria-expanded={drawer} aria-controls="app-sidebar" onClick={() => setDrawer(true)}><Menu size={21}/></button>
          {detail ? <><Link href="/models">Бизнес-модели</Link><ChevronRight size={13} aria-hidden="true"/><span>Досье</span></> : <span>{activeSection?.label ?? "Страница"}</span>}
        </div>
        <div className="app-tools">{liveAvailable ? <select className="app-demo" aria-label="Режим данных" value={mode} onChange={event => {
          document.cookie = `ventureradar_mode=${event.target.value === "demo" ? "demo" : "live"}; Path=/; Max-Age=31536000; SameSite=Lax`;
          window.location.assign(window.location.pathname.startsWith("/models/") ? "/models" : window.location.pathname);
        }}><option value="live">LIVE</option><option value="demo">Демо-данные</option></select> : <span className="app-demo"><i aria-hidden="true"/> Демо-данные</span>}{connectionError && <span className="error-text" role="status">LIVE недоступен</span>}<button type="button" className="app-search" onClick={openSearch} aria-keyshortcuts="Control+k Meta+k"><Search size={16} aria-hidden="true"/><span>Поиск и команды</span>{" "}<kbd>Ctrl K</kbd></button>
          <button type="button" className="icon-button app-theme" role="switch" aria-label="Тёмная тема" aria-checked={theme === "dark"} title={theme === "dark" ? "Светлая тема" : "Тёмная тема"} onClick={toggleTheme}>{theme === "dark" ? <Sun size={18}/> : <Moon size={18}/>}</button>
        </div>
      </header>
      <main id="main-content" className="app-main" data-section={path.split("/")[1] || "overview"}>{children}</main>
    </div>
    <Modal open={palette} onOpenChange={setPalette} title="Поиск и команды" description="Найдите модель, источник, исследование или раздел." initialFocus="[cmdk-input]">
      <Command shouldFilter={false} className="command-menu" label="Поисковый запрос">
        <div className="command-input"><Search size={18}/><Command.Input value={query} onValueChange={setQuery} placeholder="Введите название или команду…"/></div>
        <Command.List className="command-list"><Command.Empty>Совпадений нет.</Command.Empty>
          <Command.Group heading="Действия и разделы">{commands.filter(item => matches(item.label)).map(({ href, label, icon: Icon }) => <Command.Item key={href} value={href} onSelect={() => navigate(href)}><Icon size={16}/>{label}</Command.Item>)}</Command.Group>
          {terms.length > 0 && <>
            <Command.Group heading="Бизнес-модели">{models.filter(model => matches(`${model.name} ${model.analog} ${model.industry}`)).slice(0, 8).map(model => <Command.Item key={model.id} value={model.id} onSelect={() => navigate(`/models/${model.id}`)}><span>{model.name}</span><small>{model.analog}</small></Command.Item>)}</Command.Group>
            <Command.Group heading="Источники">{sources.filter(source => matches(source.title)).slice(0, 4).map(source => <Command.Item key={source.id} value={source.id} onSelect={() => navigate(source.url)}>{source.title}</Command.Item>)}</Command.Group>
            <Command.Group heading="Исследования">{state.jobs.filter(job => matches(job.query.topic)).slice(0, 4).map(job => <Command.Item key={job.id} value={job.id} onSelect={() => navigate(`/history?job=${job.id}`)}>{job.query.topic}</Command.Item>)}</Command.Group>
          </>}
        </Command.List>
        <div className="command-foot"><span><ArrowUp size={13}/><ArrowDown size={13}/> Выбор</span><span><kbd>Esc</kbd> Закрыть</span></div>
      </Command>
    </Modal>
    <Toaster position="bottom-right" offset={18} closeButton theme={theme === "dark" ? "dark" : "light"}/>
  </div>;
}
