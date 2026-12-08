import type { Metadata } from "next";
import type { ReactNode } from "react";
import "@fontsource-variable/inter";
import "./globals.css";
import { AppShell } from "@/components/app-shell";
import { WorkspaceProvider } from "@/state/workspace";
import { demoGateway } from "@/data/gateway";
import { activeMode, fetchLiveSnapshot, liveBase } from "@/data/live-server";
import localFont from "next/font/local";

const headings = localFont({ src: "./fonts/Onest.ttf", variable: "--display-type", weight: "100 900", display: "swap" });

export const metadata: Metadata = {
  title: { default: "VentureRadar — рабочее пространство исследований", template: "%s · VentureRadar" },
  description: "Исследовательское пространство для отбора и проверки бизнес-моделей с горизонтом первой продажи до 90 дней.",
};

export default async function RootLayout({ children }: { children: ReactNode }) {
  const mode = await activeMode();
  const snapshot = mode === "live" ? await fetchLiveSnapshot() : await demoGateway.getSnapshot();
  return <html lang="ru" className={headings.variable}><body><WorkspaceProvider snapshot={snapshot} liveAvailable={Boolean(liveBase())} guest={process.env.VENTURERADAR_PUBLIC_GUEST === "1"}><AppShell>{children}</AppShell></WorkspaceProvider></body></html>;
}
