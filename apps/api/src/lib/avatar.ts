import { AppError } from "@clipforge/shared";

export const MAX_AVATAR_BYTES = 256 * 1024;

export function normalizeAvatarDataUrl(value: unknown): string {
  if (typeof value !== "string") {
    throw new AppError("VALIDATION_ERROR", "A foto de perfil deve ser uma imagem JPEG.", 400);
  }
  const match = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/.exec(value.trim());
  if (!match || match[1]!.length % 4 !== 0) {
    throw new AppError("VALIDATION_ERROR", "A foto de perfil deve ser uma imagem JPEG válida.", 400);
  }
  const bytes = Buffer.from(match[1]!, "base64");
  if (bytes.length < 100 || bytes.length > MAX_AVATAR_BYTES) {
    throw new AppError("VALIDATION_ERROR", "A foto de perfil deve ter no máximo 256 KB.", 400);
  }
  if (
    bytes[0] !== 0xff ||
    bytes[1] !== 0xd8 ||
    bytes[2] !== 0xff ||
    bytes.at(-2) !== 0xff ||
    bytes.at(-1) !== 0xd9
  ) {
    throw new AppError("VALIDATION_ERROR", "O conteúdo enviado não é uma imagem JPEG válida.", 400);
  }
  return `data:image/jpeg;base64,${bytes.toString("base64")}`;
}