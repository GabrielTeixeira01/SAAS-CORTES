import { existsSync } from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";

// npm runs workspace scripts with apps/web as cwd. Loading the monorepo-level
// file here avoids propagating Node's --env-file flag into Next build workers.
const monorepoRoot = path.resolve(process.cwd(), "../..");
const rootEnvFile = path.join(monorepoRoot, ".env");
if (existsSync(rootEnvFile)) process.loadEnvFile(rootEnvFile);

const nextConfig: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  turbopack: {
    root: monorepoRoot,
  },
};

export default nextConfig;
