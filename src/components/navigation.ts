import { ArchiveX, Bell, BookOpen, CalendarClock, CircleHelp, ClipboardCheck, Database, FolderKanban, GitCompareArrows, History, LayoutDashboard, Radar, Settings2 } from "lucide-react";

export const navigation = {
  main: [
    { href: "/", label: "Обзор", icon: LayoutDashboard },
    { href: "/radar", label: "Исследования", icon: Radar },
    { href: "/models", label: "Бизнес-модели", icon: Database },
    { href: "/compare", label: "Сравнение", icon: GitCompareArrows },
    { href: "/projects", label: "Мои проекты", icon: FolderKanban },
  ],
  research: [
    { href: "/history", label: "История исследований", icon: History },
    { href: "/sources", label: "Источники", icon: BookOpen },
    { href: "/monitoring", label: "Мониторинг", icon: CalendarClock },
    { href: "/notifications", label: "Уведомления", icon: Bell },
  ],
  models: [
    { href: "/review", label: "На проверке", icon: ClipboardCheck },
    { href: "/rejected", label: "Отклонённые", icon: ArchiveX },
  ],
  utility: [
    { href: "/settings", label: "Настройки", icon: Settings2 },
    { href: "/help", label: "Помощь", icon: CircleHelp },
  ],
};

export const navItems = Object.values(navigation).flat();
