import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { webcrypto } from "node:crypto";
import { createServer } from "vite";

const hex = (bytes) => [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
async function passwordHash(password) {
  const salt = webcrypto.getRandomValues(new Uint8Array(16));
  const key = await webcrypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await webcrypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: 600000 }, key, 256);
  return `pbkdf2$600000$${hex(salt)}$${hex(new Uint8Array(bits))}`;
}
async function totp(secret, counter) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0, value = 0; const keyBytes = [];
  for (const character of secret) {
    value = (value << 5) | alphabet.indexOf(character); bits += 5;
    if (bits >= 8) { keyBytes.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  const key = await webcrypto.subtle.importKey("raw", new Uint8Array(keyBytes), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const message = new Uint8Array(8); let number = BigInt(counter);
  for (let i = 7; i >= 0; i--) { message[i] = Number(number & 255n); number >>= 8n; }
  const digest = new Uint8Array(await webcrypto.subtle.sign("HMAC", key, message));
  const offset = digest[digest.length - 1] & 15;
  const binary = ((digest[offset] & 127) << 24) | (digest[offset + 1] << 16) | (digest[offset + 2] << 8) | digest[offset + 3];
  return String(binary % 1000000).padStart(6, "0");
}

test("administrator access requires TOTP, supports one-use recovery, and re-enrolls securely", { timeout: 30_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "pcf-admin-mfa-test-"));
  const original = { TURSO_DATABASE_URL: process.env.TURSO_DATABASE_URL, TURSO_AUTH_TOKEN: process.env.TURSO_AUTH_TOKEN, SESSION_SECRET: process.env.SESSION_SECRET };
  process.env.TURSO_DATABASE_URL = `file:${join(directory, "test.sqlite")}`;
  process.env.TURSO_AUTH_TOKEN = "local-test-token";
  process.env.SESSION_SECRET = "local-test-session-secret-with-at-least-32-bytes";
  globalThis.crypto ??= webcrypto;
  const vite = await createServer({ configFile: false, root: process.cwd(), logLevel: "error", resolve: { alias: { "@": process.cwd() } }, server: { middlewareMode: true, hmr: false }, appType: "custom" });
  try {
    const [{ getDatabase }, { POST, GET }, { NextRequest }] = await Promise.all([
      vite.ssrLoadModule("/lib/turso-db.ts"), vite.ssrLoadModule("/app/api/[[...path]]/route.ts"), import("../node_modules/next/server.js"),
    ]);
    const db = getDatabase();
    await db.prepare("CREATE TABLE users (id text PRIMARY KEY,email text,password text,role text,name text,team_id text,active integer,created_at text,updated_at text)").run();
    await db.prepare("CREATE TABLE audit_log (id text PRIMARY KEY,user_id text,user_name text,action text,type text,entity text,details text,created_at text)").run();
    await db.prepare("INSERT INTO users (id,email,password,role,name,active,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)")
      .bind("admin-mfa", "admin@example.test", await passwordHash("a-long-test-password"), "ADMIN", "Test Admin", 1, new Date().toISOString(), "2026-12-01T00:00:00.000Z").run();
    const call = async (method, path, body = {}, cookie = "") => {
      const req = new NextRequest(`http://localhost/api/${path.join("/")}`, { method, headers: { origin: "http://localhost", ...(cookie ? { cookie: `phb_token=${cookie}` } : {}), "content-type": "application/json" }, ...(method === "GET" ? {} : { body: JSON.stringify(body) }) });
      const context = { params: Promise.resolve({ path }) };
      const response = method === "GET" ? await GET(req, context) : await POST(req, context);
      return { response, body: await response.json() };
    };

    let result = await call("POST", ["auth", "login"], { email: "admin@example.test", password: "a-long-test-password" });
    assert.equal(result.body.mfa_setup_required, true);
    assert.equal(result.response.headers.get("set-cookie"), null, "password-only login must not create an admin session");
    const setupToken = result.body.setupToken;
    result = await call("POST", ["auth", "mfa", "setup"], { setupToken });
    const secret = result.body.secret;
    assert.match(result.body.otpauthUrl, /^otpauth:\/\/totp\//);
    const firstCounter = Math.floor(Date.now() / 30000);
    result = await call("POST", ["auth", "mfa", "enable"], { setupToken, code: await totp(secret, firstCounter) });
    assert.equal(result.body.user.mfaVerified, true);
    assert.equal(result.body.recoveryCodes.length, 10);
    const recoveryCodes = result.body.recoveryCodes;
    const cookie = result.response.headers.get("set-cookie").split(";")[0].split("=").slice(1).join("=");

    result = await call("GET", ["auth", "me"], {}, cookie);
    assert.equal(result.response.status, 200);
    result = await call("POST", ["auth", "login"], { email: "admin@example.test", password: "a-long-test-password" });
    assert.equal(result.body.mfa_required, true);
    assert.equal(result.response.headers.get("set-cookie"), null, "password-only login must not create a verified admin session");
    const challenge = result.body.challenge;
    result = await call("POST", ["auth", "mfa", "verify"], { challenge, code: "000000" });
    assert.equal(result.response.status, 401);
    result = await call("POST", ["auth", "mfa", "verify"], { challenge, code: await totp(secret, Math.floor(Date.now() / 30000) + 1) });
    assert.equal(result.body.user.mfaVerified, true);
    result = await call("POST", ["auth", "mfa", "verify"], { challenge, code: await totp(secret, Math.floor(Date.now() / 30000) + 1) });
    assert.equal(result.response.status, 401, "a completed challenge cannot be replayed");

    result = await call("POST", ["auth", "login"], { email: "admin@example.test", password: "a-long-test-password" });
    const recoveryChallenge = result.body.challenge;
    result = await call("POST", ["auth", "mfa", "verify"], { challenge: recoveryChallenge, code: recoveryCodes[0] });
    assert.equal(result.response.status, 200);
    assert.equal(result.body.mfa_setup_required, true);
    const recoverySetupToken = result.body.setupToken;
    const recoverySetup = await call("POST", ["auth", "mfa", "setup"], { setupToken: recoverySetupToken });
    assert.notEqual(recoverySetup.body.secret, secret, "recovery starts a fresh authenticator enrollment");
    result = await call("POST", ["auth", "mfa", "enable"], { setupToken: recoverySetupToken, code: await totp(recoverySetup.body.secret, Math.floor(Date.now() / 30000)) });
    assert.equal(result.body.user.mfaVerified, true);
    assert.equal(result.body.recoveryCodes.length, 10);
  } finally {
    await vite.close();
    if (original.TURSO_DATABASE_URL === undefined) delete process.env.TURSO_DATABASE_URL; else process.env.TURSO_DATABASE_URL = original.TURSO_DATABASE_URL;
    if (original.TURSO_AUTH_TOKEN === undefined) delete process.env.TURSO_AUTH_TOKEN; else process.env.TURSO_AUTH_TOKEN = original.TURSO_AUTH_TOKEN;
    if (original.SESSION_SECRET === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = original.SESSION_SECRET;
    await rm(directory, { recursive: true, force: true });
  }
});
