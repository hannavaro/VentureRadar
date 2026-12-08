import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { navItems } from "@/components/navigation";
import { demoSnapshot } from "@/data/gateway";
import { activeMode, liveModelName } from "@/data/live-server";
import { Dashboard } from "@/features/dashboard";
import { Catalog } from "@/features/catalog";
import { ModelDetail } from "@/features/model-detail";
import { HistoryPage, RadarPage } from "@/features/research";
import { ReviewQueue, SourcesPage } from "@/features/evidence";
import { ComparePage } from "@/features/compare";
import { ProjectsPage } from "@/features/projects";
import { HelpPage, SettingsPage } from "@/features/settings";
import { MonitoringPage, NotificationsPage } from "@/features/monitoring";

type Props = { params: Promise<{ workspace?: string[] }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const [section, id] = (await params).workspace ?? [];
  const mode = await activeMode();
  const name = id && section === "models" ? mode === "demo" ? demoSnapshot.models.find(model => model.id === id)?.name
    : /^live-[a-f0-9]{24}$/.test(id) ? await liveModelName(id) : undefined : navItems.find(item => item.href === `/${section ?? ""}`)?.label;
  return name ? { title: name } : { title: "Страница не найдена" };
}

export default async function WorkspacePage({ params, searchParams }: Props) {
  const [route] = await Promise.all([params, searchParams]);
  const path = route.workspace ?? [];
  if (path.length === 0) return <Dashboard />;
  const [section, id] = path;
  if (section === "models" && path.length === 2) {
    const exists = (await activeMode()) === "demo" ? demoSnapshot.models.some(model => model.id === id) :
      /^live-[a-f0-9]{24}$/.test(id) && Boolean(await liveModelName(id));
    if (exists) return <ModelDetail key={id} id={id} />;
  }
  if (path.length !== 1) notFound();
  switch (section) {
    case "radar": return <RadarPage />;
    case "models": return <Catalog />;
    case "compare": return <ComparePage />;
    case "projects": return <ProjectsPage />;
    case "review": return <ReviewQueue key="review" type="review" />;
    case "rejected": return <ReviewQueue key="rejected" type="rejected" />;
    case "history": return <HistoryPage />;
    case "sources": return <SourcesPage />;
    case "settings": return <SettingsPage />;
    case "monitoring": return <MonitoringPage />;
    case "notifications": return <NotificationsPage />;
    case "help": return <HelpPage />;
    default: notFound();
  }
}
