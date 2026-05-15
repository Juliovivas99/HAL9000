import "./globals.css";
import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  title: "HAL Agent Harness",
  description: "Realtime multimodal agent dashboard",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-hal-bg text-hal-text antialiased">{children}</body>
    </html>
  );
}
