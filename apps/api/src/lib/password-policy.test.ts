import assert from "node:assert/strict";
import test from "node:test";
import {
  existingPasswordSchema,
  newPasswordSchema,
  passwordRequirements,
} from "./password-policy.js";

test("new passwords require length, an uppercase letter and a special character", () => {
  assert.equal(newPasswordSchema.safeParse("segura!1").success, false);
  assert.equal(newPasswordSchema.safeParse("Segura123").success, false);
  assert.equal(newPasswordSchema.safeParse("Ab!1").success, false);
  assert.equal(newPasswordSchema.safeParse("Senha!123").success, true);
});

test("uppercase accented letters and non-ASCII special characters are supported", () => {
  assert.equal(newPasswordSchema.safeParse("Árvore#123").success, true);
  assert.deepEqual(passwordRequirements("Árvore#123"), {
    length: true,
    uppercase: true,
    specialCharacter: true,
  });
});

test("spaces do not count as the required special character", () => {
  assert.equal(newPasswordSchema.safeParse("Senha 123").success, false);
});

test("existing passwords remain accepted during login and current-password checks", () => {
  assert.equal(existingPasswordSchema.safeParse("antiga").success, true);
  assert.equal(existingPasswordSchema.safeParse("").success, false);
});
