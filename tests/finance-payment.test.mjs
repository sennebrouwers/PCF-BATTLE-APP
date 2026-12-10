import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { webcrypto } from "node:crypto";
import { createServer } from "vite";

test("fixed deposit, final delegation approval, assistant assignment, and recalculated balance work together", { timeout: 30_000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), "pcf-payment-test-"));
  const original = {
    TURSO_DATABASE_URL: process.env.TURSO_DATABASE_URL,
    TURSO_AUTH_TOKEN: process.env.TURSO_AUTH_TOKEN,
    SESSION_SECRET: process.env.SESSION_SECRET,
    NODE_ENV: process.env.NODE_ENV,
  };
  process.env.NODE_ENV = "test";
  process.env.TURSO_DATABASE_URL = "file:" + join(directory, "test.sqlite");
  process.env.TURSO_AUTH_TOKEN = "local-test-token";
  process.env.SESSION_SECRET = "local-test-session-secret-with-at-least-32-bytes";
  globalThis.crypto ??= webcrypto;
  const vite = await createServer({
    configFile: false,
    root: process.cwd(),
    logLevel: "error",
    resolve: { alias: { "@": process.cwd() } },
    server: { middlewareMode: true, hmr: false },
    appType: "custom",
  });

  try {
    const [{ getDatabase }, route, { NextRequest }] = await Promise.all([
      vite.ssrLoadModule("/lib/turso-db.ts"),
      vite.ssrLoadModule("/app/api/[[...path]]/route.ts"),
      import("../node_modules/next/server.js"),
    ]);
    const { POST, PUT, DELETE, GET } = route;
    const db = getDatabase();
    const updatedAt = "2026-09-29T00:00:00.000Z";
    await db.prepare("CREATE TABLE users (id text PRIMARY KEY, role text, active integer, updated_at text, team_id text)").run();
    await db.prepare("CREATE TABLE audit_log (id text PRIMARY KEY, user_id text, user_name text, action text, type text, entity text, details text, created_at text)").run();
    await db.prepare("INSERT INTO users (id,role,active,updated_at,team_id) VALUES (?,?,?,?,?),(?,?,?,?,?)")
      .bind("admin-test", "ADMIN", 1, updatedAt, null, "team-user", "TEAM", 1, updatedAt, "team-test")
      .run();
    await db.prepare("CREATE TABLE teams (id text PRIMARY KEY, name text, contact_person text, contact_email text, phone text, expected_delegation_size integer, review_status text, created_at text, updated_at text)").run();
    await db.prepare("INSERT INTO teams (id,name,contact_person,contact_email,phone,expected_delegation_size,review_status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)")
      .bind("team-test", "Test Team", "Contact Person", "contact@example.test", "+32123456789", 5, "approved_payment_open", updatedAt, updatedAt)
      .run();
    await db.prepare("CREATE TABLE delegation_members (id text PRIMARY KEY, team_id text, name text, member_type text, role text, player_role text, classification_points real, staff_role text, custom_staff_role text, dob text, dietary text, accessibility_needs text, notes text, number integer, photo text, privacy_consent integer, photo_consent integer, assistant_player_id text, assistant_unassigned integer DEFAULT 0, created_at text, updated_at text)").run();
    await db.prepare("INSERT INTO delegation_members (id,team_id,name,member_type,role,created_at,updated_at) VALUES (?,?,?,?,?,?,?),(?,?,?,?,?,?,?),(?,?,?,?,?,?,?),(?,?,?,?,?,?,?),(?,?,?,?,?,?,?)")
      .bind(
        "member-1", "team-test", "Member One", "STAFF", "STAFF", updatedAt, updatedAt,
        "member-2", "team-test", "Member Two", "STAFF", "STAFF", updatedAt, updatedAt,
        "member-3", "team-test", "Member Three", "STAFF", "STAFF", updatedAt, updatedAt,
        "member-4", "team-test", "Member Four", "STAFF", "STAFF", updatedAt, updatedAt,
        "member-5", "team-test", "Member Five", "STAFF", "STAFF", updatedAt, updatedAt,
      )
      .run();
    await db.prepare("CREATE TABLE rooms (id text PRIMARY KEY, team_id text, number text, capacity integer, room_type text)").run();
    await db.prepare("CREATE TABLE room_assignments (room_id text, member_id text)").run();
    await db.prepare("CREATE TABLE tournaments (id text PRIMARY KEY, active integer, fixed_tournament_costs real, single_room_supplement real)").run();
    await db.prepare("INSERT INTO tournaments (id,active,fixed_tournament_costs,single_room_supplement) VALUES ('tournament-test',1,NULL,0)").run();
    await db.prepare("CREATE TABLE payments (id text PRIMARY KEY,team_id text,amount real,description text,status text,due_date text,last_reminder_at text,notes text,created_at text,updated_at text)").run();
    await db.prepare("CREATE TABLE invoices (id text PRIMARY KEY,team_id text NOT NULL,invoice_number text NOT NULL UNIQUE,invoice_type text NOT NULL,participant_count integer NOT NULL,unit_price real NOT NULL,subtotal real NOT NULL,deposit_percentage real NOT NULL,total_amount real NOT NULL,issued_at text NOT NULL,due_at text,status text NOT NULL DEFAULT 'issued',snapshot text NOT NULL,created_at text NOT NULL,updated_at text NOT NULL)").run();
    await db.prepare("INSERT INTO invoices (id,team_id,invoice_number,invoice_type,participant_count,unit_price,subtotal,deposit_percentage,total_amount,issued_at,due_at,status,snapshot,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("invoice-test", "team-test", "PCFB-2026-0001", "DEPOSIT", 16, 325, 5200, 30, 1560, updatedAt, "2027-02-01", "issued", JSON.stringify({ invoice_kind: "fixed_deposit" }), updatedAt, updatedAt)
      .run();
    await db.prepare("INSERT INTO invoices (id,team_id,invoice_number,invoice_type,participant_count,unit_price,subtotal,deposit_percentage,total_amount,issued_at,due_at,status,snapshot,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .bind("invoice-other", "team-other", "PCFB-2026-0002", "BALANCE", 1, 200, 200, 30, 200, updatedAt, "2027-03-01", "issued", "{}", updatedAt, updatedAt)
      .run();

    async function tokenFor(id, role, teamId) {
      const payload = Buffer.from(JSON.stringify({
        id,
        role,
        teamId,
        exp: Date.now() + 60 * 60 * 1000,
        sv: updatedAt,
      })).toString("base64").replace(/=/g, "");
      const key = await webcrypto.subtle.importKey("raw", Buffer.from(process.env.SESSION_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
      const signature = Buffer.from(await webcrypto.subtle.sign("HMAC", key, Buffer.from(payload))).toString("hex");
      return payload + "." + signature;
    }
    const adminToken = await tokenFor("admin-test", "ADMIN", null);
    const teamToken = await tokenFor("team-user", "TEAM", "team-test");
    function request(path, body, token, method = "POST") {
      return new NextRequest("http://localhost/api/" + path, {
        method,
        headers: { origin: "http://localhost", cookie: "phb_token=" + token, "content-type": "application/json" },
        ...(method === "GET" ? {} : { body: JSON.stringify(body || {}) }),
      });
    }
    async function post(path, body, token) {
      const response = await POST(request(path, body, token), { params: Promise.resolve({ path: path.split("/") }) });
      return { status: response.status, body: await response.json() };
    }
    async function put(path, body, token) {
      const response = await PUT(request(path, body, token, "PUT"), { params: Promise.resolve({ path: path.split("/") }) });
      return { status: response.status, body: await response.json() };
    }
    async function remove(path, token) {
      const response = await DELETE(request(path, {}, token, "DELETE"), { params: Promise.resolve({ path: path.split("/") }) });
      return { status: response.status, body: await response.json() };
    }
    async function get(path, token) {
      const response = await GET(request(path, undefined, token, "GET"), { params: Promise.resolve({ path: path.split("/") }) });
      return { status: response.status, body: await response.json() };
    }

    const firstDepositPayment = { invoice_id: "invoice-test", amount: 750, idempotency_key: "deposit-payment-1" };
    assert.equal((await post("finance/record-payment", firstDepositPayment, adminToken)).status, 201);
    const duplicate = await post("finance/record-payment", firstDepositPayment, adminToken);
    assert.equal(duplicate.status, 200);
    assert.equal(duplicate.body.duplicate, true);
    assert.equal((await post("finance/record-payment", { ...firstDepositPayment, amount: 760 }, adminToken)).status, 409);
    assert.equal((await post("finance/record-payment", { ...firstDepositPayment, invoice_id: "invoice-other" }, adminToken)).status, 409);
    const overpayment = await post("finance/record-payment", { invoice_id: "invoice-test", amount: 1000, idempotency_key: "deposit-overpay" }, adminToken);
    assert.equal(overpayment.status, 422);
    assert.equal(overpayment.body.outstanding, 810);
    const lastDepositPayment = await post("finance/record-payment", { invoice_id: "invoice-test", amount: 810, idempotency_key: "deposit-payment-2" }, adminToken);
    assert.equal(lastDepositPayment.status, 201);
    assert.equal(lastDepositPayment.body.outstanding, 0);
    const balanceBeforeFinalList = await db.prepare("SELECT id FROM invoices WHERE team_id=? AND invoice_type='BALANCE'").bind("team-test").first();
    assert.equal(balanceBeforeFinalList, null, "a deposit payment must not lock or prematurely create the final balance invoice");

    assert.equal((await remove("delegation/member-5", teamToken)).status, 200, "team can reduce delegation size after the deposit");
    const addPlaceholder = await post("delegation", { name: "Unassigned Assistant", role: "ASSISTANT", member_type: "ASSISTANT", assistant_unassigned: 1 }, teamToken);
    assert.equal(addPlaceholder.status, 201, "team can add an assistant position after the deposit");
    const placeholderId = addPlaceholder.body.id;
    const beforeSubmit = await db.prepare("SELECT COUNT(*) count FROM delegation_members WHERE team_id=?").bind("team-test").first();
    assert.equal(Number(beforeSubmit.count), 5, "an unassigned assistant counts as one delegation position");

    const submission = await post("delegation/final-list", {}, teamToken);
    assert.equal(submission.status, 200);
    assert.equal(submission.body.delegation_status, "PENDING_APPROVAL");
    const approval = await post("delegation/final-list", { team_id: "team-test", action: "approve" }, adminToken);
    assert.equal(approval.status, 200);
    assert.equal(approval.body.delegation_status, "CONFIRMED");
    let balance = await db.prepare("SELECT id,total_amount,status FROM invoices WHERE team_id=? AND invoice_type='BALANCE'").bind("team-test").first();
    assert.equal(Number(balance.total_amount), 65, "five members owe €1,625 less the confirmed €1,560 deposit");

    const adminAdd = await post("delegation", { team_id: "team-test", name: "Admin Added Member", role: "STAFF", member_type: "STAFF" }, adminToken);
    assert.equal(adminAdd.status, 201);
    balance = await db.prepare("SELECT total_amount,status FROM invoices WHERE team_id=? AND invoice_type='BALANCE'").bind("team-test").first();
    assert.equal(Number(balance.total_amount), 390, "admin delegation changes recalculate an unpaid balance");
    assert.equal(balance.status, "issued");
    const depositPaid = await db.prepare("SELECT COALESCE(SUM(amount),0) total FROM finance_payments WHERE invoice_id='invoice-test'").first();
    assert.equal(Number(depositPaid.total), 1560, "admin changes preserve the confirmed deposit payment");

    const assigned = await put("delegation_members/" + placeholderId, {
      name: "Assistant One",
      dob: "1980-05-01",
      role: "ASSISTANT",
      member_type: "ASSISTANT",
      assistant_unassigned: 0,
      dietary: "None",
      accessibility_needs: "None",
      privacy_consent: 0,
      photo_consent: 0,
    }, teamToken);
    assert.equal(assigned.status, 200, "teams can assign an assistant after list approval");
    const placeholder = await db.prepare("SELECT name,assistant_unassigned FROM delegation_members WHERE id=?").bind(placeholderId).first();
    assert.equal(placeholder.name, "Assistant One");
    assert.equal(Number(placeholder.assistant_unassigned), 0);
    const teamSummary = await get("finance", teamToken);
    assert.equal(teamSummary.status, 200);
    assert.equal(teamSummary.body.team_summaries[0].current_delegation_size, 6);
    assert.equal(teamSummary.body.team_summaries[0].assigned_assistant_count, 1);
    assert.equal(teamSummary.body.team_summaries[0].unassigned_assistant_count, 0);
    assert.equal(Number(teamSummary.body.team_summaries[0].total_participation_fee), 1950);
    assert.equal(Number(teamSummary.body.team_summaries[0].estimated_remaining_balance), 390);

    const lockedAdd = await post("delegation", { name: "Late Member", role: "STAFF", member_type: "STAFF" }, teamToken);
    assert.equal(lockedAdd.status, 409, "teams cannot change the confirmed delegation size");
    const finalPayment = await post("finance/record-payment", { invoice_id: balance.id || "", amount: 390, idempotency_key: "final-payment-1" }, adminToken);
    assert.equal(finalPayment.status, 201);
    assert.equal(finalPayment.body.outstanding, 0);
    const paymentTotals = await db.prepare("SELECT COUNT(*) count,COALESCE(SUM(amount),0) total FROM finance_payments WHERE team_id=?").bind("team-test").first();
    assert.equal(Number(paymentTotals.count), 3);
    assert.equal(Number(paymentTotals.total), 1950);
    const finalSummary = await get("finance", teamToken);
    assert.equal(finalSummary.body.team_summaries[0].total_outstanding, 0);
    assert.equal(finalSummary.body.team_summaries[0].balance_status, "Paid");
  } finally {
    await vite.close();
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(directory, { recursive: true, force: true });
  }
});
