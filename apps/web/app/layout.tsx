import type { Metadata } from "next";
import type { ReactNode } from "react";

import { Providers } from "@/components/providers";

import "./globals.css";
import "./modern.css";

export const metadata: Metadata = {
  title: "ClipForge AI — transforme vídeos longos em cortes virais",
  description:
    "Encontre os melhores momentos de vídeos longos e exporte clipes verticais com legendas sincronizadas.",
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="pt-BR">
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
