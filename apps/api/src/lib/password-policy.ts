import { z } from "zod";

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 128;

const uppercasePattern = /\p{Lu}/u;
const specialCharacterPattern = /[^\p{L}\p{N}\s]/u;

export function passwordRequirements(password: string) {
  return {
    length:
      password.length >= PASSWORD_MIN_LENGTH &&
      password.length <= PASSWORD_MAX_LENGTH,
    uppercase: uppercasePattern.test(password),
    specialCharacter: specialCharacterPattern.test(password),
  };
}

export const newPasswordSchema = z
  .string({ required_error: "A senha é obrigatória." })
  .min(
    PASSWORD_MIN_LENGTH,
    `A senha deve ter pelo menos ${PASSWORD_MIN_LENGTH} caracteres.`,
  )
  .max(
    PASSWORD_MAX_LENGTH,
    `A senha deve ter no máximo ${PASSWORD_MAX_LENGTH} caracteres.`,
  )
  .refine(
    (password) => uppercasePattern.test(password),
    "A senha deve ter pelo menos uma letra maiúscula.",
  )
  .refine(
    (password) => specialCharacterPattern.test(password),
    "A senha deve ter pelo menos um caractere especial.",
  );

// Login and the current-password check must continue accepting older passwords.
// The stronger policy is applied only whenever a password is created or replaced.
export const existingPasswordSchema = z
  .string({ required_error: "A senha é obrigatória." })
  .min(1, "A senha é obrigatória.")
  .max(PASSWORD_MAX_LENGTH, "A senha informada é muito longa.");
