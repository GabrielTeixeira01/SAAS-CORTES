import type { User } from "@clipforge/database";

declare module "fastify" {
  interface FastifyRequest {
    currentUser: User;
    rawBody?: Buffer;
  }

  interface FastifyContextConfig {
    auth?: boolean;
    rawBody?: boolean;
  }
}

export {};
