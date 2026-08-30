import assert from "node:assert/strict";
import test from "node:test";
import {
  cookieValue,
  createSessionToken,
  expiredSessionCookie,
  SESSION_COOKIE_NAME,
  sessionCookie,
  sessionTokenHash,
} from "./local-auth.js";

test("session tokens are random and only their SHA-256 hash is persisted", () => {
  const first = createSessionToken();
  const second = createSessionToken();

  assert.notEqual(first, second);
  assert.match(first, /^[A-Za-z0-9_-]{43}$/);
  assert.match(sessionTokenHash(first), /^[a-f0-9]{64}$/);
  assert.equal(sessionTokenHash(first), sessionTokenHash(first));
});

test("the production session cookie is HttpOnly, host-only and secure", () => {
  const token = createSessionToken();
  const header = sessionCookie(token, 24, true);

  assert.match(header, new RegExp(`^${SESSION_COOKIE_NAME}=`));
  assert.match(header, /; HttpOnly/);
  assert.match(header, /; SameSite=Lax/);
  assert.match(header, /; Path=\//);
  assert.match(header, /; Max-Age=86400/);
  assert.match(header, /; Secure$/);
  assert.doesNotMatch(header, /; Domain=/i);
  assert.equal(cookieValue(header, SESSION_COOKIE_NAME), token);
});

test("clearing a session preserves its security attributes", () => {
  const header = expiredSessionCookie(true);
  assert.match(header, /Max-Age=0/);
  assert.match(header, /HttpOnly/);
  assert.match(header, /Secure/);
});
