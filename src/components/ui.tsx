"use client";

import Link from "next/link";
import Image from "next/image";
import * as Dialog from "@radix-ui/react-dialog";
import { ArrowDownRight, ArrowUpRight, CircleCheck, CircleDashed, CircleX, FlaskConical, SearchX, X } from "lucide-react";
import { useRef, type ReactNode } from "react";
import { confidenceLabels, outcomesText, researchLabels, type Model, type Outcome, type ResearchStatus } from "@/domain/schema";

export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: ReactNode }) {
  return <header className="page-heading"><div><h1>{title}</h1>{description && <p>{description}</p>}</div>{actions && <div className="actions">{actions}</div>}</header>;
}

export function PanelHeader({ title, description, actions }: { title: string; description?: string; actions?: ReactNode }) {
  return <header className="panel-heading"><div><h2>{title}</h2>{description && <p>{description}</p>}</div>{actions && <div className="actions">{actions}</div>}</header>;
}

export function DemoTag({ children = "Демо-данные" }: { children?: ReactNode }) {
  return <span className="demo-tag"><FlaskConical size={13} aria-hidden="true" />{children}</span>;
}

export function Score({ value }: { value: number }) {
  return <span className="score" data-high={value >= 75}><span aria-hidden="true" className="score-rail"><i style={{ width: `${value}%` }} /></span><b>{value}</b></span>;
}

export function OutcomeBadge({ outcome, criterion = false }: { outcome: Outcome; criterion?: boolean }) {
  const Icon = outcome === "passed" ? CircleCheck : outcome === "review" ? CircleDashed : CircleX;
  const text = criterion ? { passed: "Подтверждено", review: "Недостаточно данных", rejected: "Не соответствует" }[outcome] : outcomesText[outcome];
  return <span className={`status status-${outcome}`}><Icon size={13} aria-hidden="true" />{text}</span>;
}

export function JobBadge({ status }: { status: ResearchStatus }) {
  const tone = status === "complete" ? "passed" : status === "error" ? "rejected" : status === "paused" || status === "review" ? "review" : "neutral";
  return <span className={`status status-${tone}`}><span className="status-dot" aria-hidden="true" />{researchLabels[status]}</span>;
}

export function Confidence({ level }: { level: Model["confidence"] }) {
  return <span className="confidence"><i data-level={level} aria-hidden="true" />{confidenceLabels[level]}</span>;
}

export function Empty({ title, message, action }: { title: string; message: string; action?: ReactNode }) {
  return <section className="empty"><SearchX size={25} aria-hidden="true" /><h2>{title}</h2><p>{message}</p>{action}</section>;
}

export function ModelMark({ model }: { model: Pick<Model, "logoPath"> }) {
  return model.logoPath ? <Image className="model-logo" src={model.logoPath} alt="" width={28} height={28} unoptimized/> : null;
}

export function TextLink({ href, children, down = false }: { href: string; children: ReactNode; down?: boolean }) {
  const Icon = down ? ArrowDownRight : ArrowUpRight;
  return <Link className="text-link" href={href}>{children}<Icon size={15} aria-hidden="true" /></Link>;
}

export function Modal({ open, onOpenChange, title, description, initialFocus, children }: { open: boolean; onOpenChange: (open: boolean) => void; title: string; description?: string; initialFocus?: string; children: ReactNode }) {
  const previous = useRef<HTMLElement | null>(null);
  const content = useRef<HTMLDivElement>(null);
  return <Dialog.Root open={open} onOpenChange={onOpenChange}><Dialog.Portal><Dialog.Overlay className="overlay" /><Dialog.Content ref={content} className="dialog" {...(!description ? { "aria-describedby": undefined } : {})} onOpenAutoFocus={event => {
    previous.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!initialFocus) return;
    const target = content.current?.querySelector<HTMLElement>(initialFocus);
    if (target) { event.preventDefault(); target.focus(); }
  }} onCloseAutoFocus={event => {
    if (previous.current?.isConnected) { event.preventDefault(); previous.current.focus(); }
  }}>
    <div className="dialog-heading"><Dialog.Title>{title}</Dialog.Title><Dialog.Close className="icon-button" aria-label="Закрыть"><X size={18} /></Dialog.Close></div>
    {description && <Dialog.Description className="dialog-description">{description}</Dialog.Description>}{children}
  </Dialog.Content></Dialog.Portal></Dialog.Root>;
}
