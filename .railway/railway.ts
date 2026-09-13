import {
  defineRailway,
  github,
  group,
  postgres,
  project,
  redis,
  service,
} from "railway/iac";

const repository = "GabrielTeixeira01/SAAS-CORTES";
const branch = "main";

export default defineRailway((ctx) => {
  const database = postgres("postgres");
  const cache = redis("redis");

  const web = service("web", {
    source: github(repository, { branch }),
    build: {
      builder: "DOCKERFILE",
      dockerfilePath: "apps/web/Dockerfile",
      watchPatterns: ["/apps/web/**", "/package.json", "/package-lock.json"],
    },
    healthcheck: "/",
    healthcheckTimeout: 300,
    replicas: 1,
    env: {
      NODE_ENV: "production",
      NEXT_PUBLIC_API_URL: ctx.shared.NEXT_PUBLIC_API_URL,
      NEXT_PUBLIC_REQUIRE_AUTH: "true",
    },
  });

  const api = service("api", {
    source: github(repository, { branch }),
    build: {
      builder: "DOCKERFILE",
      dockerfilePath: "apps/api/Dockerfile",
      watchPatterns: [
        "/apps/api/**",
        "/packages/**",
        "/package.json",
        "/package-lock.json",
        "/tsconfig.base.json",
      ],
    },
    preDeploy: "npm run db:deploy",
    healthcheck: "/ready",
    healthcheckTimeout: 300,
    replicas: 1,
    deploy: {
      restartPolicyType: "ALWAYS",
    },
    env: {
      NODE_ENV: "production",
      HOST: "0.0.0.0",
      DATABASE_URL: database.env.DATABASE_URL,
      REDIS_URL: cache.env.REDIS_URL,
      API_URL: ctx.shared.API_URL,
      WEB_URL: ctx.shared.WEB_URL,
      CORS_ORIGINS: ctx.shared.CORS_ORIGINS,
      TRUST_PROXY_HOPS: "1",
      AUTH_MODE: "local",
      AUTH_JWT_SECRET: ctx.shared.AUTH_JWT_SECRET,
      GOOGLE_CLIENT_ID: ctx.shared.GOOGLE_CLIENT_ID,
      GOOGLE_CLIENT_SECRET: ctx.shared.GOOGLE_CLIENT_SECRET,
      EMAIL_PROVIDER: "gmail",
      GMAIL_USER: ctx.shared.GMAIL_USER,
      GMAIL_APP_PASSWORD: ctx.shared.GMAIL_APP_PASSWORD,
      EMAIL_FROM: ctx.shared.EMAIL_FROM,
      EMAIL_REPLY_TO: ctx.shared.EMAIL_REPLY_TO,
      R2_ENDPOINT: ctx.shared.R2_ENDPOINT,
      R2_ACCOUNT_ID: ctx.shared.R2_ACCOUNT_ID,
      R2_REGION: "auto",
      R2_ACCESS_KEY_ID: ctx.shared.R2_ACCESS_KEY_ID,
      R2_SECRET_ACCESS_KEY: ctx.shared.R2_SECRET_ACCESS_KEY,
      R2_BUCKET: ctx.shared.R2_BUCKET,
      R2_FORCE_PATH_STYLE: "false",
      STRIPE_SECRET_KEY: ctx.shared.STRIPE_SECRET_KEY,
      STRIPE_WEBHOOK_SECRET: ctx.shared.STRIPE_WEBHOOK_SECRET,
      STRIPE_PRICE_STARTER_MONTHLY:
        ctx.shared.STRIPE_PRICE_STARTER_MONTHLY,
      STRIPE_PRICE_STARTER_ANNUAL: ctx.shared.STRIPE_PRICE_STARTER_ANNUAL,
      STRIPE_PRICE_PRO_MONTHLY: ctx.shared.STRIPE_PRICE_PRO_MONTHLY,
      STRIPE_PRICE_PRO_ANNUAL: ctx.shared.STRIPE_PRICE_PRO_ANNUAL,
      STRIPE_PORTAL_CONFIGURATION_ID:
        ctx.shared.STRIPE_PORTAL_CONFIGURATION_ID,
    },
  });

  const worker = service("worker", {
    source: github(repository, { branch }),
    build: {
      builder: "DOCKERFILE",
      dockerfilePath: "apps/worker/Dockerfile",
      watchPatterns: [
        "/apps/worker/**",
        "/packages/**",
        "/package.json",
        "/package-lock.json",
        "/tsconfig.base.json",
      ],
    },
    replicas: 1,
    deploy: {
      restartPolicyType: "ALWAYS",
    },
    env: {
      NODE_ENV: "production",
      DATABASE_URL: database.env.DATABASE_URL,
      REDIS_URL: cache.env.REDIS_URL,
      WEB_URL: ctx.shared.WEB_URL,
      EMAIL_NOTIFICATIONS_ENABLED: "true",
      EMAIL_PROVIDER: "gmail",
      GMAIL_USER: ctx.shared.GMAIL_USER,
      GMAIL_APP_PASSWORD: ctx.shared.GMAIL_APP_PASSWORD,
      EMAIL_FROM: ctx.shared.EMAIL_FROM,
      EMAIL_REPLY_TO: ctx.shared.EMAIL_REPLY_TO,
      R2_ENDPOINT: ctx.shared.R2_ENDPOINT,
      R2_ACCOUNT_ID: ctx.shared.R2_ACCOUNT_ID,
      R2_ACCESS_KEY_ID: ctx.shared.R2_ACCESS_KEY_ID,
      R2_SECRET_ACCESS_KEY: ctx.shared.R2_SECRET_ACCESS_KEY,
      R2_BUCKET: ctx.shared.R2_BUCKET,
      AI_PROVIDER: "ollama",
      OLLAMA_API_KEY: ctx.shared.OLLAMA_API_KEY,
      OLLAMA_API_URL: "https://ollama.com/api",
      OLLAMA_MODEL: "gpt-oss:120b",
      AI_FALLBACK_ENABLED: "false",
      WORKER_CONCURRENCY: "1",
      RENDER_CONCURRENCY: "1",
      WHISPER_MODEL: "small",
      WHISPER_DEVICE: "cpu",
      WHISPER_COMPUTE_TYPE: "int8",
    },
  });

  const backend = group("Backend", [database, cache, api, worker]);
  return project(ctx.projectName ?? "clipforge", {
    resources: [web, backend],
  });
});