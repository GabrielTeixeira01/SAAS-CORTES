/* App Router applies these font links globally from the root layout. */
/* eslint-disable @next/next/no-page-custom-font */
import type { Metadata } from "next";
import type { ReactNode } from "react";

import { Providers } from "@/components/providers";

import "./globals.css";
import "./modern.css";
import "./workspace.css";

export const metadata: Metadata = {
  title: "ClipForge AI — transforme vídeos longos em cortes virais",
  description:
    "Encontre os melhores momentos de vídeos longos e exporte clipes verticais com legendas sincronizadas.",
  icons: {
    icon: "/clipforge-symbol.png",
    apple: "/clipforge-symbol.png",
  },
};

export default function RootLayout({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <html lang="pt-BR">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
        <link
          href="https://fonts.googleapis.com/css2?family=Barlow+Condensed:wght@400;500;600;700;800;900&family=Inter:wght@300;400;500;600&display=swap"
          rel="stylesheet"
        />
      </head>
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
