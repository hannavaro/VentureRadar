"use client";

import Link from "next/link";
import { ArrowDownRight, ArrowUpRight, FileText, PanelRightClose } from "lucide-react";
import { budgetLabel, classify, durationLabel } from "@/domain/calculations";
import type { Model } from "@/domain/schema";
import { useWorkspace } from "@/state/workspace";
import { VentureScore } from "./venture-score";
import { Confidence, OutcomeBadge } from "./ui";

export function ModelPreview({ model, href, onClose }: { model: Model; href: string; onClose: () => void }) {
  const { sources, state } = useWorkspace();
  const passed = model.checks.filter(check => check.result === "passed").length;
  const issue = model.checks.find(check => check.result === "rejected") ?? model.checks.find(check => check.result === "review");
  const sourceHref = new URL(href, "https://local.invalid");
  sourceHref.searchParams.set("tab", "sources");
  return <aside id="model-preview" className="model-preview" aria-label="Досье выбранной бизнес-модели">
    <header className="preview-label"><span>Досье модели</span><button type="button" className="icon-button" aria-label="Свернуть досье" title="Свернуть досье" onClick={onClose}><PanelRightClose size={18}/></button></header>
    <div aria-live="polite">
      <p className="preview-sector">{model.industry} · {model.market}</p><h2>{model.name}</h2><p className="preview-summary">{model.problem}.</p>
    </div>
    <div className="preview-score"><VentureScore model={model} weights={state.profile.weights} large/><div><OutcomeBadge outcome={classify(model.checks)}/><small>{passed} из {model.checks.length} критериев</small></div></div>
    <dl className="preview-facts"><div><dt>Бюджет запуска</dt><dd>{budgetLabel(model)}</dd></div><div><dt>До MVP</dt><dd>{durationLabel(model)}</dd></div></dl>
    <section className="preview-next"><ArrowDownRight size={17} aria-hidden="true"/><div><h3>{issue ? "Что требует проверки" : "Что проверить первым"}</h3><p>{issue ? issue.explanation : `${model.reason}.`}</p></div></section>
    <div className="preview-evidence"><Link className="text-link" href={sourceHref.pathname + sourceHref.search}><FileText size={15}/>{sources.filter(source => source.modelId === model.id).length} источников</Link><Confidence level={model.confidence}/></div>
    <Link href={href} className="preview-link">Открыть полное досье <ArrowUpRight size={17}/></Link>
  </aside>;
}
