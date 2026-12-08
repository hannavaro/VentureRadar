"use client";

import { Info } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { finalScore, scoreBreakdown } from "@/domain/calculations";
import type { Model, Weights } from "@/domain/schema";

export function VentureScore({ model, weights, large = false }: { model: Model; weights: Weights; large?: boolean }) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const timer = useRef<number | null>(null);
  const [anchor, setAnchor] = useState<{ left: number; top: number; above: boolean } | null>(null);
  const value = finalScore(model, weights);

  function show(button: HTMLButtonElement) {
    if (timer.current !== null) window.clearTimeout(timer.current);
    const rect = button.getBoundingClientRect();
    const width = Math.min(290, window.innerWidth - 24);
    const above = window.innerHeight - rect.bottom < 255 && rect.top > 240;
    const top = above ? rect.top - 8 : rect.bottom + 8;
    const left = Math.max(12, Math.min(window.innerWidth - width - 12, rect.left + rect.width / 2 - width / 2));
    setAnchor({ left, top, above });
  }

  function closeSoon() {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setAnchor(null), 120);
  }

  useEffect(() => () => { if (timer.current !== null) window.clearTimeout(timer.current); }, []);

  useEffect(() => {
    if (!anchor) return;
    const dismiss = () => setAnchor(null);
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") dismiss(); };
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !trigger.current?.contains(event.target) && !document.getElementById(id)?.contains(event.target)) dismiss();
    };
    window.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", dismiss);
    window.addEventListener("keydown", escape);
    window.addEventListener("pointerdown", outside);
    return () => { window.removeEventListener("scroll", dismiss, true); window.removeEventListener("resize", dismiss); window.removeEventListener("keydown", escape); window.removeEventListener("pointerdown", outside); };
  }, [anchor, id]);

  if (value === null) return <span className={large ? "vr-score vr-score-large" : "muted"}><span>{large && <small>Предварительная оценка</small>}<span>{large ? "Нет итогового балла" : "—"}</span></span>{large && <small>{model.live?.decisionScope === "legacy" ? "Критерии гипотезы требуют отдельной проверки" : `Подтверждено ${model.checks.filter(check => check.result === "passed").length} из 5 критериев`}</small>}</span>;

  return <>
    <button ref={trigger} className={`vr-score${large ? " vr-score-large" : ""}`} type="button" data-high={value >= 75}
      aria-label={large ? undefined : `Venture Score ${value} из 100: ${model.name}`} aria-describedby={anchor ? id : undefined}
      onPointerEnter={event => { if (event.pointerType !== "touch") show(event.currentTarget); }} onPointerLeave={closeSoon}
      onFocus={event => show(event.currentTarget)} onBlur={closeSoon}
      onClick={event => show(event.currentTarget)}>
      <span>{large && <small>Venture Score <Info size={12}/></small>}<strong>{value}</strong>{large && <em>/ 100</em>}</span>
      <span className="vr-score-rail" aria-hidden="true"><i style={{ width: `${value}%` }}/></span>
      {large && <span className="sr-only">{model.name}</span>}
    </button>
    {anchor && createPortal(<div role="tooltip" id={id} className="vr-score-tooltip" data-above={anchor.above} style={{ left: anchor.left, top: anchor.top }}
      onPointerEnter={() => { if (timer.current !== null) window.clearTimeout(timer.current); }} onPointerLeave={closeSoon}>
      <header><b>Venture Score</b><strong>{value}<small> / 100</small></strong></header>
      <dl>{scoreBreakdown(model, weights).map(item => <div key={item.label}><dt>{item.label}</dt><dd>{item.value} × {item.weight}%</dd></div>)}</dl>
      <p>Взвешенная оценка гипотезы по шести критериям.</p>
    </div>, document.body)}
  </>;
}
