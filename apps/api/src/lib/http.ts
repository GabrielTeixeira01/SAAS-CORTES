import type { FastifyReply, FastifyRequest } from "fastify";
import { AppError } from "@clipforge/shared";
import type { output, ZodTypeAny } from "zod";

export function parseWith<TSchema extends ZodTypeAny>(
  schema: TSchema,
  value: unknown,
): output<TSchema> {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new AppError("VALIDATION_ERROR", "Invalid request data", 400, {
      issues: result.error.issues.map((issue) => ({
        path: issue.path.join("."),
        message: issue.message,
        code: issue.code,
      })),
    });
  }
  return result.data as output<TSchema>;
}

export function requireCurrentUser(request: FastifyRequest) {
  if (!request.currentUser) {
    throw new AppError("UNAUTHORIZED", "Authentication required", 401);
  }
  return request.currentUser;
}

export function noContent(reply: FastifyReply) {
  return reply.code(204).send();
}

export function jsonStringify(payload: unknown): string {
  return JSON.stringify(payload, (_key, value: unknown) => {
    if (typeof value === "bigint") return value.toString();
    return value;
  });
}
