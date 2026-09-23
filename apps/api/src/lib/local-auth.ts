import {
  createHash,
  createHmac,
  randomBytes,
  scrypt as scryptCallback,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";

const scrypt = promisify(scryptCallback);
const passwordKeyLength = 64;

export const SESSION_COOKIE_NAME = "clipforge_session";

function base64Url(value: Buffer | string) { return Buffer.from(value).toString("base64url"); }
function sign(value: string, secret: string) { return createHmac("sha256", secret).update(value).digest("base64url"); }

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  const derived = await scrypt(password, salt, passwordKeyLength) as Buffer;
  return `scrypt$${base64Url(salt)}$${base64Url(derived)}`;
}

export async function verifyPassword(password: string, stored: string) {
  const [algorithm, encodedSalt, encodedHash] = stored.split("$");
  if (algorithm !== "scrypt" || !encodedSalt || !encodedHash) return false;
  const salt = Buffer.from(encodedSalt, "base64url");
  const expected = Buffer.from(encodedHash, "base64url");
  if (salt.length !== 16 || expected.length !== passwordKeyLength) return false;
  try {
    const actual = await scrypt(password, salt, expected.length) as Buffer;
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function cookieValue(header: string | undefined, name: string) {
  const encodedValue = (header ?? "")
    .split(";")
    .map((entry) => entry.trim().split("=", 2))
    .find(([key, value]) => key === name && value)?.[1];
  if (!encodedValue) return undefined;
  try {
    return decodeURIComponent(encodedValue);
  } catch {
    return undefined;
  }
}

export function sessionCookie(token: string, ttlHours: number, secure: boolean) {
  const maxAge = Math.max(1, Math.floor(ttlHours * 60 * 60));
  const sameSite = secure ? "None" : "Lax";
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=${sameSite}; Path=/; Max-Age=${maxAge}; Priority=High${secure ? "; Secure" : ""}`;
}

export function expiredSessionCookie(secure: boolean) {
  const sameSite = secure ? "None" : "Lax";
  return `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=${sameSite}; Path=/; Max-Age=0; Priority=High${secure ? "; Secure" : ""}`;
}

export function createSessionToken() {
  return randomBytes(32).toString("base64url");
}

export function sessionTokenHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export function createOAuthState(secret: string) {
  const value = base64Url(randomBytes(32));
  return `${value}.${sign(value, secret)}`;
}

export function verifyOAuthState(state: string, secret: string) {
  const parts = state.split(".");
  if (parts.length !== 2) return false;
  const [value, signature] = parts;
  if (!value || !signature) return false;
  const expected = sign(value, secret);
  return signature.length === expected.length && timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
}
