import { existsSync } from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";

// npm runs workspace scripts with apps/web as cwd, while this monorepo keeps
// its environment files at the repository root. Keep development and
// production credentials isolated instead of merging both files.
const rootEnvFile = path.resolve(
  process.cwd(),
  process.env.NODE_ENV === "development" ? "../../.env" : "../../.env.production",
);
if (existsSync(rootEnvFile)) process.loadEnvFile(rootEnvFile);

const nextConfig: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  async rewrites() {
    const upstream = (process.env.NEXT_PUBLIC_API_URL || "http://localhost:3333").replace(/\/$/, "");
    return [{ source: "/api/v1/:path*", destination: `${upstream}/v1/:path*` }];
  },
};

export default nextConfig;
