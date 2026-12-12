import { NextRequest, NextResponse } from "next/server";
import { issueSignedToken, presignUrl } from "@vercel/blob";
import { getDatabase } from "@/lib/turso-db";
import { deleteBlob, readBlob, writeBlob } from "@/lib/blob-storage";
import { removeMatchAndScheduleItem } from "@/lib/match-deletion";
import { deliverEmail } from "@/lib/email-delivery";
import { answerTournamentQuestion, calculateGroupStandings, parseAiKnowledge } from "@/lib/tournament-assistant";
import { getPublicFaq } from "@/lib/public-faq";
import { optimizePracticalImage, optimizeSponsorLogo } from "@/lib/sponsor-images";
import { PCF_BATTLE_2027 } from "@/lib/powerchair-battle-2027";

const db = getDatabase;
const now = () => new Date().toISOString();
const uuid = () => crypto.randomUUID();
const roundMoney = (value: number) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
const PARTICIPATION_FEE = PCF_BATTLE_2027.participationFee;
const FIXED_DEPOSIT = PCF_BATTLE_2027.fixedDeposit;
const DEPOSIT_DEADLINE = PCF_BATTLE_2027.depositDeadline;
const FINAL_DELEGATION_DEADLINE = PCF_BATTLE_2027.finalDelegationDeadline;
const FINAL_PAYMENT_DEADLINE = PCF_BATTLE_2027.finalPaymentDeadline;
const ASSISTANT_DETAILS_DEADLINE = PCF_BATTLE_2027.assistantDetailsDeadline;
const secureToken = (bytes = 24) => {
  const values = crypto.getRandomValues(new Uint8Array(bytes));
  return [...values].map((value) => value.toString(16).padStart(2, "0")).join("").toUpperCase();
};
type PublicDataCachePayload = {
  tournaments: unknown[];
  teams: unknown[];
  links: { category?: string; active?: number | null }[];
  matches: { status?: string | null }[];
  [key: string]: unknown;
};
let publicDataCache: { expiresAt: number; payload: PublicDataCachePayload } | null = null;
let practicalDataCache: { expiresAt: number; payload: unknown } | null = null;
const securityHeaders = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
};
const MAX_JSON_BODY_BYTES = 2 * 1024 * 1024;
// Vercel rejects function request bodies above 4.5 MB before this handler runs.
// Leave room for multipart boundaries and headers under that platform limit.
const MAX_UPLOAD_FILE_BYTES = 4 * 1024 * 1024;
const MAX_UPLOAD_BODY_BYTES = MAX_UPLOAD_FILE_BYTES + 64 * 1024;
const MAX_DIRECT_UPLOAD_FILE_BYTES = 10 * 1024 * 1024;
const DIRECT_UPLOAD_CONTENT_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "application/pdf",
]);
async function readJsonObject(req: NextRequest): Promise<
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; status: 400 | 413 | 422; error: string }
> {
  if (!req.body) return { ok: true, value: {} };
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_JSON_BODY_BYTES) {
        await reader.cancel();
        return { ok: false, status: 413, error: "Request body is too large" };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, status: 400, error: "Could not read request body" };
  } finally {
    reader.releaseLock();
  }
  if (!total) return { ok: true, value: {} };
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return { ok: false, status: 400, error: "Request body must be valid JSON" };
  }
  if (!isRecord(parsed)) return { ok: false, status: 422, error: "Request body must be a JSON object" };
  return { ok: true, value: parsed };
}
async function readBoundedFormData(req: NextRequest): Promise<
  | { ok: true; value: FormData }
  | { ok: false; status: 400 | 413; error: string }
> {
  if (!req.body) return { ok: false, status: 400, error: "Choose a file to upload" };
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_UPLOAD_BODY_BYTES) {
        await reader.cancel();
        return { ok: false, status: 413, error: "Upload must be 4 MB or smaller" };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, status: 400, error: "Could not read upload" };
  } finally {
    reader.releaseLock();
  }
  try {
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const request = new Request(req.url, { method: "POST", headers: req.headers, body: bytes });
    return { ok: true, value: await request.formData() };
  } catch {
    return { ok: false, status: 400, error: "Upload must use valid multipart form data" };
  }
}
type ScheduleRecord = {
  id: string;
  label?: string;
  match_id?: string;
  item_type?: string;
  match_date?: string;
  start_time?: string;
  duration_minutes?: number | string;
  court?: string;
  home_team_id?: string;
  away_team_id?: string;
  referee_ids?: string[] | string;
  [key: string]: unknown;
};
type ScheduleProposal = Partial<ScheduleRecord> & { id?: string };
type ScheduledEntry = { item: ScheduleRecord; start: number; end: number };
type RuntimeEnv = {
  SESSION_SECRET?: string;
  RESEND_API_KEY?: string;
  RESEND_FROM?: string;
  SITE_ORIGIN?: string;
  BUCKET: {
    get: (key: string) => Promise<{ body?: ReadableStream; httpMetadata?: Record<string, string>; customMetadata?: Record<string, string> } | null>;
    put: (key: string, value: ReadableStream, options?: Record<string, unknown>) => Promise<unknown>;
  };
};
const runtimeEnv = process.env as unknown as RuntimeEnv;
type SessionUser = { id: string; role: string; name?: string; exp: number; sv: string; [key: string]: unknown };
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function parseSessionUser(value: unknown): SessionUser | null {
  if (!isRecord(value) || typeof value.id !== "string" || typeof value.role !== "string" || typeof value.exp !== "number" || typeof value.sv !== "string") return null;
  return value as SessionUser;
}
const out = (data: unknown, status = 200) =>
  NextResponse.json(data, { status, headers: securityHeaders });
function logServerError(request: NextRequest, error: unknown) {
  const requestId = crypto.randomUUID();
  console.error(JSON.stringify({
    event: "api_error",
    requestId,
    path: new URL(request.url).pathname,
    error: error instanceof Error ? error.name : "UnknownError",
  }));
  return requestId;
}

function hasAllowedFileSignatureBytes(contentType: string, bytes: Uint8Array) {
  const startsWith = (signature: number[]) => signature.every((value, index) => bytes[index] === value);
  if (contentType === "application/pdf") return startsWith([0x25, 0x50, 0x44, 0x46]);
  if (contentType === "image/png") return startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  if (contentType === "image/jpeg") return startsWith([0xff, 0xd8, 0xff]);
  if (contentType === "image/gif") return startsWith([0x47, 0x49, 0x46, 0x38]);
  if (contentType === "image/webp") return startsWith([0x52, 0x49, 0x46, 0x46]) && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
  return false;
}
async function hasAllowedFileSignature(file: Blob) {
  return hasAllowedFileSignatureBytes(file.type, new Uint8Array(await file.slice(0, 16).arrayBuffer()));
}
async function readStreamPrefix(stream: ReadableStream<Uint8Array>, length = 16) {
  const reader = stream.getReader(),
    bytes = new Uint8Array(length);
  let total = 0;
  try {
    while (total < length) {
      const { done, value } = await reader.read();
      if (done) break;
      const take = Math.min(value.byteLength, length - total);
      bytes.set(value.subarray(0, take), total);
      total += take;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  return bytes.subarray(0, total);
}
function isOwnedUploadReference(value: unknown, ownerId: string) {
  const match = String(value || "").match(/^\/api\/files\/([A-Za-z0-9._-]{1,180})$/);
  return Boolean(match && match[1].startsWith(`${ownerId}-`));
}
function practicalImagePath(value: unknown) {
  const match = String(value || "").match(/^\/api\/files\/([A-Za-z0-9._-]{1,180})$/);
  return match?.[1];
}
async function removeUnreferencedBlob(reference: unknown) {
  const objectKey = practicalImagePath(reference);
  if (!objectKey) return;
  let stillReferenced: unknown;
  try {
    const url = String(reference);
    stillReferenced = await db().prepare(
      "SELECT 1 FROM links WHERE url=? OR dark_url=? UNION ALL SELECT 1 FROM teams WHERE logo=? OR team_photo=? UNION ALL SELECT 1 FROM delegation_members WHERE photo=? UNION ALL SELECT 1 FROM users WHERE photo=? UNION ALL SELECT 1 FROM tournaments WHERE venue_image=? OR hotel_image=? LIMIT 1",
    ).bind(url, url, url, url, url, url, url, url).first();
  } catch (error) {
    console.error(JSON.stringify({ event: "blob_cleanup_check_failed", objectKey, error: error instanceof Error ? error.name : "UnknownError" }));
    return;
  }
  if (stillReferenced) return;
  try {
    await deleteBlob(objectKey);
  } catch (error) {
    console.error(JSON.stringify({ event: "blob_cleanup_failed", objectKey, error: error instanceof Error ? error.name : "UnknownError" }));
  }
}
let scheduleSchemaReady: Promise<void> | null = null;
let contactsSchemaReady: Promise<void> | null = null;
let mvpSchemaReady: Promise<void> | null = null;
let financeSchemaReady: Promise<void> | null = null;
let preregistrationSchemaReady: Promise<void> | null = null;
let securitySchemaReady: Promise<void> | null = null;
let mfaSchemaReady: Promise<void> | null = null;
let mediaSchemaReady: Promise<void> | null = null;
let consentSchemaReady: Promise<void> | null = null;
let teamPreparationSchemaReady: Promise<void> | null = null;
let rateLimitCleanupAt = 0;
async function ensureConsentSchema() {
  if (consentSchemaReady) return consentSchemaReady;
  consentSchemaReady = (async () => {
    for (const statement of [
      "ALTER TABLE delegation_members ADD COLUMN privacy_consent integer DEFAULT 0 NOT NULL",
      "ALTER TABLE delegation_members ADD COLUMN photo_consent integer DEFAULT 0 NOT NULL",
    ]) {
      try {
        await db().prepare(statement).run();
      } catch (error) {
        if (!/duplicate column|already exists/i.test(String(error instanceof Error ? error.message : error))) throw error;
      }
    }
  })();
  try {
    await consentSchemaReady;
  } catch (error) {
    consentSchemaReady = null;
    throw error;
  }
}
async function ensureMediaSchema() {
  if (mediaSchemaReady) return mediaSchemaReady;
  mediaSchemaReady = (async () => {
    await ensureConsentSchema();
    for (const statement of [
      "ALTER TABLE teams ADD COLUMN team_photo text",
      "ALTER TABLE users ADD COLUMN photo text",
      "ALTER TABLE links ADD COLUMN dark_url text",
    ]) {
      try {
        await db().prepare(statement).run();
      } catch (error) {
        if (!/duplicate column|already exists/i.test(String(error instanceof Error ? error.message : error))) throw error;
      }
    }
  })();
  try {
    await mediaSchemaReady;
  } catch (error) {
    mediaSchemaReady = null;
    throw error;
  }
}
async function ensureSecuritySchema() {
  if (securitySchemaReady) return securitySchemaReady;
  securitySchemaReady = (async () => {
    await ensureMfaSchema();
    await db().prepare("CREATE TABLE IF NOT EXISTS login_attempts (identifier text PRIMARY KEY NOT NULL,attempts integer NOT NULL DEFAULT 0,locked_until text,updated_at text NOT NULL)").run();
    await db().prepare("CREATE INDEX IF NOT EXISTS idx_login_attempts_updated_at ON login_attempts(updated_at)").run();
    await db().prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_normalized ON users(lower(email))").run();
    await db().prepare("DELETE FROM login_attempts WHERE updated_at<?").bind(new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString()).run();
    rateLimitCleanupAt = Date.now();
  })();
  try {
    await securitySchemaReady;
  } catch (error) {
    securitySchemaReady = null;
    throw error;
  }
}
async function ensureMfaSchema() {
  if (mfaSchemaReady) return mfaSchemaReady;
  mfaSchemaReady = (async () => {
    for (const statement of [
      "ALTER TABLE users ADD COLUMN mfa_secret text",
      "ALTER TABLE users ADD COLUMN mfa_pending_secret text",
      "ALTER TABLE users ADD COLUMN mfa_enabled integer NOT NULL DEFAULT 0",
      "ALTER TABLE users ADD COLUMN mfa_last_counter integer",
      "ALTER TABLE users ADD COLUMN mfa_recovery_codes text",
    ]) {
      try {
        await db().prepare(statement).run();
      } catch (error) {
        if (!/duplicate column|already exists/i.test(String(error instanceof Error ? error.message : error))) throw error;
      }
    }
  })();
  try { await mfaSchemaReady; }
  catch (error) { mfaSchemaReady = null; throw error; }
}
async function isRateLimited(scope: string, req: NextRequest, limit: number, windowMs: number) {
  await ensureSecuritySchema();
  if (Date.now() - rateLimitCleanupAt > 60 * 60 * 1000) {
    rateLimitCleanupAt = Date.now();
    await db().prepare("DELETE FROM login_attempts WHERE updated_at<?").bind(new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString()).run();
  }
  const bucket = Math.floor(Date.now() / windowMs);
  const identifier = await sha(`rate:${scope}:${clientAddress(req)}:${bucket}`);
  const timestamp = now();
  await db().prepare("INSERT INTO login_attempts (identifier,attempts,locked_until,updated_at) VALUES (?,1,NULL,?) ON CONFLICT(identifier) DO UPDATE SET attempts=login_attempts.attempts+1,updated_at=excluded.updated_at").bind(identifier, timestamp).run();
  const row = await db().prepare("SELECT attempts FROM login_attempts WHERE identifier=?").bind(identifier).first<{ attempts: number }>();
  return Number(row?.attempts || 0) > limit;
}
async function ensurePreregistrationSchema() {
  if (preregistrationSchemaReady) return preregistrationSchemaReady;
  preregistrationSchemaReady = (async () => {
    for (const statement of [
      "ALTER TABLE preregistrations ADD COLUMN selected integer DEFAULT 0 NOT NULL",
      "ALTER TABLE preregistrations ADD COLUMN registration_confirmation_sent_at text",
      "ALTER TABLE preregistrations ADD COLUMN registration_confirmation_claimed_at text",
      "ALTER TABLE preregistrations ADD COLUMN selection_email_sent_at text",
      "ALTER TABLE preregistrations ADD COLUMN portal_invitation_sent_at text",
      "ALTER TABLE preregistrations ADD COLUMN decision_email_claimed_at text",
      "ALTER TABLE preregistrations ADD COLUMN portal_invitation_claimed_at text",
      "ALTER TABLE preregistrations ADD COLUMN waiting_list integer DEFAULT 0 NOT NULL",
    ]) {
      try {
        await db().prepare(statement).run();
      } catch (error) {
        if (!/duplicate column|already exists/i.test(String(error instanceof Error ? error.message : error))) throw error;
      }
    }
    await db().prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_preregistrations_tournament_email_normalized ON preregistrations(tournament_id,lower(email))").run();
  })();
  try {
    await preregistrationSchemaReady;
  } catch (error) {
    preregistrationSchemaReady = null;
    throw error;
  }
}
async function ensureFinanceSchema() {
  if (financeSchemaReady) return financeSchemaReady;
  financeSchemaReady = (async () => {
    await db().prepare("CREATE TABLE IF NOT EXISTS finance_settings (id text PRIMARY KEY NOT NULL,price_per_person real DEFAULT 325,deposit_percentage real DEFAULT 30,deposit_due_days integer DEFAULT 30,final_due_days integer DEFAULT 30,deposit_due_date text,final_due_date text,legal_name text,address text,vat_number text,email text,iban text,bic text,bank_name text,updated_at text NOT NULL)").run();
    for (const statement of [
      "ALTER TABLE finance_settings ADD COLUMN deposit_due_date text",
      "ALTER TABLE finance_settings ADD COLUMN final_due_date text",
    ]) {
      try {
        await db().prepare(statement).run();
      } catch (error) {
        if (!/duplicate column|already exists/i.test(String(error instanceof Error ? error.message : error))) throw error;
      }
    }
    await db().prepare("CREATE TABLE IF NOT EXISTS invoices (id text PRIMARY KEY NOT NULL,team_id text NOT NULL,invoice_number text NOT NULL UNIQUE,invoice_type text NOT NULL,participant_count integer NOT NULL,unit_price real NOT NULL,subtotal real NOT NULL,deposit_percentage real NOT NULL,total_amount real NOT NULL,issued_at text NOT NULL,due_at text,status text NOT NULL DEFAULT 'issued',snapshot text NOT NULL,created_at text NOT NULL,updated_at text NOT NULL)").run();
    await db().prepare("CREATE TABLE IF NOT EXISTS finance_payments (id text PRIMARY KEY NOT NULL,invoice_id text NOT NULL,team_id text NOT NULL,amount real NOT NULL,method text NOT NULL,reference text,received_at text NOT NULL,note text,provider_payment_id text UNIQUE,idempotency_key text,created_at text NOT NULL,updated_at text NOT NULL)").run();
    try { await db().prepare("ALTER TABLE finance_payments ADD COLUMN idempotency_key text").run(); } catch { /* already migrated */ }
    try { await db().prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_finance_payments_idempotency ON finance_payments(idempotency_key) WHERE idempotency_key IS NOT NULL").run(); } catch { /* older SQLite compatibility */ }
    await db().batch([
      db().prepare("CREATE INDEX IF NOT EXISTS idx_invoices_team_type_status ON invoices(team_id,invoice_type,status)"),
      db().prepare("CREATE INDEX IF NOT EXISTS idx_finance_payments_invoice ON finance_payments(invoice_id)"),
      db().prepare("CREATE INDEX IF NOT EXISTS idx_finance_payments_team ON finance_payments(team_id)"),
    ]);
    await db().prepare("INSERT OR IGNORE INTO finance_settings (id,updated_at) VALUES ('default',?)").bind(now()).run();
    await db().prepare("UPDATE finance_settings SET price_per_person=325,deposit_percentage=30,deposit_due_date='2027-02-01',final_due_date='2027-03-01' WHERE id='default'").run();
    await db().prepare("UPDATE finance_settings SET final_due_days=30 WHERE id='default' AND (final_due_days IS NULL OR final_due_days=90)").run();
  })();
  try { await financeSchemaReady; } catch (error) { financeSchemaReady = null; throw error; }
}
async function ensureTeamPreparationSchema() {
  if (teamPreparationSchemaReady) return teamPreparationSchemaReady;
  teamPreparationSchemaReady = (async () => {
    for (const statement of [
      "ALTER TABLE teams ADD COLUMN emergency_contact_name text",
      "ALTER TABLE teams ADD COLUMN emergency_contact_phone text",
      "ALTER TABLE teams ADD COLUMN portal_setup_completed integer NOT NULL DEFAULT 0",
      "ALTER TABLE delegation_members ADD COLUMN accessibility_needs text",
      "ALTER TABLE delegation_members ADD COLUMN unassigned_assistant integer NOT NULL DEFAULT 0",
      "ALTER TABLE teams ADD COLUMN delegation_status text NOT NULL DEFAULT 'Draft'",
      "ALTER TABLE teams ADD COLUMN delegation_confirmed_at text",
      "ALTER TABLE teams ADD COLUMN confirmed_delegation_size integer",
      "ALTER TABLE teams ADD COLUMN confirmed_player_count integer",
      "ALTER TABLE teams ADD COLUMN delegation_exception_open integer NOT NULL DEFAULT 0",
    ]) {
      try {
        await db().prepare(statement).run();
      } catch (error) {
        if (!/duplicate column|already exists/i.test(String(error instanceof Error ? error.message : error))) throw error;
      }
    }
  })();
  try {
    await teamPreparationSchemaReady;
  } catch (error) {
    teamPreparationSchemaReady = null;
    throw error;
  }
}
async function teamHasPaidDeposit(teamId: string) {
  await ensureFinanceSchema();
  const payment: any = await db().prepare(
    "SELECT COALESCE(SUM(p.amount),0) AS paid FROM finance_payments p JOIN invoices i ON i.id=p.invoice_id WHERE i.team_id=? AND i.invoice_type='DEPOSIT' AND i.status!='cancelled'",
  ).bind(teamId).first();
  // An invoice status can be stale or migrated. Only confirmed payment rows
  // satisfy the fixed deposit obligation.
  return roundMoney(Number(payment?.paid || 0)) >= FIXED_DEPOSIT;
}
async function ensureFixedDepositInvoice(teamId: string, actor: SessionUser) {
  await ensureFinanceSchema();
  const existing: any = await db().prepare("SELECT * FROM invoices WHERE team_id=? AND invoice_type='DEPOSIT' AND status!='cancelled' ORDER BY issued_at DESC LIMIT 1").bind(teamId).first();
  if (existing) {
    const paidRow: any = await db().prepare("SELECT COALESCE(SUM(amount),0) paid FROM finance_payments WHERE invoice_id=?").bind(existing.id).first();
    const paid = roundMoney(Number(paidRow?.paid || 0));
    const originalSnapshot = (() => { try { return JSON.parse(String(existing.snapshot || "{}")); } catch { return {}; } })();
    const mismatched = Number(existing.total_amount) !== FIXED_DEPOSIT ||
      Number(existing.participant_count) !== PCF_BATTLE_2027.delegationLimit ||
      Number(existing.unit_price) !== PARTICIPATION_FEE ||
      Number(existing.deposit_percentage) !== 30 || existing.due_at !== DEPOSIT_DEADLINE;
    if (mismatched) {
      const needsReview = paid > 0 || paid > FIXED_DEPOSIT || Boolean(originalSnapshot.fixed_deposit_review_required);
      const snapshot = JSON.stringify({
        ...originalSnapshot,
        invoice_kind: "fixed_deposit",
        deposit_amount: FIXED_DEPOSIT,
        deposit_percentage: 30,
        maximum_delegation_size: PCF_BATTLE_2027.delegationLimit,
        unit_price: PARTICIPATION_FEE,
        ...(needsReview ? { fixed_deposit_review_required: true } : {}),
        legacy_deposit_values: {
          total_amount: Number(existing.total_amount || 0),
          participant_count: Number(existing.participant_count || 0),
          unit_price: Number(existing.unit_price || 0),
          deposit_percentage: Number(existing.deposit_percentage || 0),
          due_at: existing.due_at || null,
        },
      });
      const status = paid >= FIXED_DEPOSIT ? "paid" : paid > 0 ? "partially_paid" : "issued";
      await db().prepare("UPDATE invoices SET participant_count=?,unit_price=?,subtotal=?,deposit_percentage=?,total_amount=?,due_at=?,status=?,snapshot=?,updated_at=? WHERE id=?")
        .bind(PCF_BATTLE_2027.delegationLimit, PARTICIPATION_FEE, FIXED_DEPOSIT, 30, FIXED_DEPOSIT, DEPOSIT_DEADLINE, status, snapshot, now(), existing.id).run();
      if (!originalSnapshot.fixed_deposit_migration_logged) {
        await log(actor, "MIGRATE_FIXED_DEPOSIT_INVOICE", "invoice", existing.id, {
          team_id: teamId,
          invoice_number: existing.invoice_number,
          previous_amount: Number(existing.total_amount || 0),
          recorded_payments: paid,
          review_required: needsReview,
        });
        const markedSnapshot = JSON.stringify({ ...JSON.parse(snapshot), fixed_deposit_migration_logged: true });
        await db().prepare("UPDATE invoices SET snapshot=? WHERE id=?").bind(markedSnapshot, existing.id).run();
      }
    }
    return { id: existing.id, invoice_number: existing.invoice_number };
  }
  const team: any = await db().prepare("SELECT id,name,address FROM teams WHERE id=?").bind(teamId).first();
  if (!team) return null;
  const year = new Date().getUTCFullYear();
  const sequence: any = await db().prepare("SELECT COUNT(*) count FROM invoices WHERE invoice_number LIKE ?").bind(`PCFB-${year}-%`).first();
  const invoiceNumber = `PCFB-${year}-${String(Number(sequence?.count || 0) + 1).padStart(4, "0")}`;
  const timestamp = now(), id = uuid();
  const snapshot = JSON.stringify({
    invoice_kind: "fixed_deposit",
    deposit_amount: FIXED_DEPOSIT,
    deposit_percentage: 30,
    maximum_delegation_size: PCF_BATTLE_2027.delegationLimit,
    unit_price: PARTICIPATION_FEE,
    team_name: team.name || "Team",
    billing_address: team.address || null,
  });
  await db().prepare("INSERT INTO invoices (id,team_id,invoice_number,invoice_type,participant_count,unit_price,subtotal,deposit_percentage,total_amount,issued_at,due_at,status,snapshot,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .bind(id, teamId, invoiceNumber, "DEPOSIT", PCF_BATTLE_2027.delegationLimit, PARTICIPATION_FEE, FIXED_DEPOSIT, 30, FIXED_DEPOSIT, timestamp, DEPOSIT_DEADLINE, "issued", snapshot, timestamp, timestamp).run();
  await log(actor, "ISSUE_FIXED_DEPOSIT_INVOICE", "invoice", id, { team_id: teamId, invoice_number: invoiceNumber, amount: FIXED_DEPOSIT });
  return { id, invoice_number: invoiceNumber };
}
function brusselsDate() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Brussels", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}
function isValidDateOnly(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}
function focusOnboardingStage(stages: any[], key: string) {
  for (const stage of stages) {
    if (stage.state === "current") stage.state = stage.done ? "completed" : "upcoming";
  }
  const next = stages.find((stage) => stage.key === key);
  if (next && !next.done) next.state = "current";
}
async function delegationState(teamId: string) {
  const row: any = await db().prepare("SELECT delegation_status FROM teams WHERE id=?").bind(teamId).first();
  return String(row?.delegation_status || "Draft");
}
async function teamCanEditDelegation(teamId: string) {
  if (brusselsDate() > FINAL_DELEGATION_DEADLINE)
    await autoFinalizeExpiredDelegation(teamId);
  const row: any = await db().prepare("SELECT delegation_status,delegation_exception_open FROM teams WHERE id=?").bind(teamId).first();
  return String(row?.delegation_status || "Draft") === "Draft" && (brusselsDate() <= FINAL_DELEGATION_DEADLINE || Number(row?.delegation_exception_open || 0) === 1);
}
async function autoFinalizeExpiredDelegation(teamId: string) {
  if (!teamId || brusselsDate() <= FINAL_DELEGATION_DEADLINE) return;
  await Promise.all([ensureScheduleSchema(), ensureTeamPreparationSchema(), ensureConsentSchema()]);
  const finalized = await db().transaction(async (transaction) => {
    const team: any = await transaction.prepare("SELECT id,delegation_status,delegation_exception_open FROM teams WHERE id=?").bind(teamId).first();
    if (!team || team.delegation_status !== "Draft" || Number(team.delegation_exception_open || 0) === 1) return null;
    const [memberCount, playerCount]: any[] = await Promise.all([
      transaction.prepare("SELECT COUNT(*) count FROM delegation_members WHERE team_id=? AND COALESCE(role,'')!='REFEREE' AND COALESCE(member_type,'')!='REFEREE'").bind(teamId).first(),
      transaction.prepare("SELECT COUNT(*) count FROM delegation_members WHERE team_id=? AND (member_type='PLAYER' OR role='PLAYER')").bind(teamId).first(),
    ]);
    const size = Number(memberCount?.count || 0), players = Number(playerCount?.count || 0);
    const status = size >= 1 && size <= 16 && players <= 8 ? "Confirmed" : "Pending Approval";
    const timestamp = now();
    const result = await transaction.prepare(
      "UPDATE teams SET delegation_status=?,delegation_confirmed_at=?,confirmed_delegation_size=?,confirmed_player_count=?,delegation_exception_open=0,updated_at=? WHERE id=? AND delegation_status='Draft' AND COALESCE(delegation_exception_open,0)=0",
    ).bind(status, status === "Confirmed" ? timestamp : null, status === "Confirmed" ? size : null, status === "Confirmed" ? players : null, timestamp, teamId).run();
    return result.meta.changes ? { status, size, players } : null;
  });
  if (!finalized) return;
  await log(null, finalized.status === "Confirmed" ? "AUTO_CONFIRM_FINAL_DELEGATION" : "FINAL_DELEGATION_REQUIRES_ADMIN_REVIEW", "team", teamId, {
    delegation_size: finalized.size,
    players: finalized.players,
    deadline: FINAL_DELEGATION_DEADLINE,
  });
  if (finalized.status === "Confirmed") await syncConfirmedBalanceInvoice(teamId, null);
}
async function invalidateTeamConfirmationAfterEdit(teamId: string) {
  if (!teamId) return;
  const result = await db().prepare(
    "UPDATE teams SET review_status='information_incomplete',review_snapshot=NULL,approved_snapshot=NULL,team_reviewed_at=NULL,team_reviewed_by=NULL,admin_reviewed_at=NULL,admin_reviewed_by=NULL,review_message=CASE WHEN review_status='approved_payment_open' THEN ? WHEN review_status='awaiting_admin' THEN ? WHEN review_status='changes_requested' THEN ? ELSE review_message END,updated_at=? WHERE id=? AND review_status IN ('awaiting_admin','approved_payment_open','changes_requested')",
  ).bind(
    "Your saved team details changed after approval. The admin can review the latest version; the fixed deposit remains unchanged.",
    "Your saved team details changed while registration review was pending. The administrator can review the latest version.",
    "You saved updates after the admin requested changes. The latest version is ready for review.",
    now(),
    teamId,
  ).run();
  if (!result.meta.changes) return;
}
async function ensureMvpSchema() {
  if (mvpSchemaReady) return mvpSchemaReady;
  mvpSchemaReady = (async () => {
    await db().prepare("CREATE TABLE IF NOT EXISTS mvp_votes (id text PRIMARY KEY NOT NULL,tournament_id text NOT NULL,referee_id text NOT NULL,category text NOT NULL,candidate_id text NOT NULL,created_at text NOT NULL,UNIQUE(tournament_id,referee_id,category))").run();
    await db().prepare("CREATE TABLE IF NOT EXISTS mvp_settings (tournament_id text PRIMARY KEY NOT NULL,enabled integer DEFAULT 0 NOT NULL,assistant_coach_eligible integer DEFAULT 1 NOT NULL)").run();
  })();
  try { await mvpSchemaReady; } catch (error) { mvpSchemaReady = null; throw error; }
}
async function ensureScheduleSchema() {
  if (scheduleSchemaReady) return scheduleSchemaReady;
  scheduleSchemaReady = (async () => {
  // Persist this migration marker so serverless cold starts do not re-run
  // dozens of idempotent DDL statements. Bump the key when adding migrations.
  await db().prepare("CREATE TABLE IF NOT EXISTS app_schema_migrations (name text PRIMARY KEY NOT NULL, applied_at text NOT NULL)").run();
  const migration = await db().prepare("SELECT name FROM app_schema_migrations WHERE name=?").bind("schedule-v1").first<{ name: string }>();
  if (migration) return;
  // Schedule was introduced after the first production schema. Keep the
  // endpoint self-healing for databases that missed a later migration instead
  // of allowing a missing table/column to surface as an opaque 500.
  await db().prepare("CREATE TABLE IF NOT EXISTS schedule_items (id text PRIMARY KEY NOT NULL,tournament_id text NOT NULL,item_type text NOT NULL,match_id text,label text,match_date text,start_time text,duration_minutes integer,court text,sort_order integer DEFAULT 0 NOT NULL,active integer DEFAULT 1 NOT NULL,created_at text NOT NULL,updated_at text NOT NULL)").run();
  await db().batch([
    db().prepare("CREATE INDEX IF NOT EXISTS idx_schedule_tournament_order ON schedule_items(tournament_id,active,sort_order,id)"),
    db().prepare("CREATE INDEX IF NOT EXISTS idx_schedule_match ON schedule_items(match_id)"),
    db().prepare("CREATE INDEX IF NOT EXISTS idx_room_assignments_room_member ON room_assignments(room_id,member_id)"),
  ]);
  // Room numbers are assigned later by the hotel. Multiple newly-created
  // rooms therefore need to be allowed to remain blank for now.
  await db().prepare("DROP INDEX IF EXISTS rooms_number_unique").run();
  await db().prepare("CREATE TABLE IF NOT EXISTS mvp_votes (id text PRIMARY KEY NOT NULL,tournament_id text NOT NULL,referee_id text NOT NULL,category text NOT NULL,candidate_id text NOT NULL,created_at text NOT NULL,UNIQUE(tournament_id,referee_id,category))").run();
  await db().prepare("CREATE TABLE IF NOT EXISTS mvp_settings (tournament_id text PRIMARY KEY NOT NULL,enabled integer DEFAULT 0 NOT NULL,assistant_coach_eligible integer DEFAULT 1 NOT NULL)").run();
  for (const statement of [
    "ALTER TABLE preregistrations ADD COLUMN status text DEFAULT 'registered' NOT NULL",
    "ALTER TABLE preregistrations ADD COLUMN confirmation_sent_at text",
    "ALTER TABLE preregistrations ADD COLUMN selection_sent_at text",
    "ALTER TABLE preregistrations ADD COLUMN portal_invite_sent_at text",
    "ALTER TABLE preregistrations ADD COLUMN selected integer DEFAULT 0 NOT NULL",
    "ALTER TABLE preregistrations ADD COLUMN registration_confirmation_sent_at text",
    "ALTER TABLE preregistrations ADD COLUMN selection_email_sent_at text",
    "ALTER TABLE preregistrations ADD COLUMN portal_invitation_sent_at text",
    "ALTER TABLE links ADD COLUMN dark_url text",
    "CREATE INDEX IF NOT EXISTS idx_matches_tournament_schedule ON matches(tournament_id,match_date,start_time)",
    "CREATE INDEX IF NOT EXISTS idx_matches_tournament_group ON matches(tournament_id,group_id)",
    "CREATE INDEX IF NOT EXISTS idx_schedule_items_match ON schedule_items(match_id)",
    "ALTER TABLE schedule_items ADD COLUMN court text",
    "ALTER TABLE tournaments ADD COLUMN schedule_start_time text DEFAULT '09:00'",
    "ALTER TABLE tournaments ADD COLUMN schedule_half_duration_minutes integer DEFAULT 15",
    "ALTER TABLE tournaments ADD COLUMN schedule_changeover_minutes integer DEFAULT 5",
    "ALTER TABLE tournaments ADD COLUMN schedule_min_rest_minutes integer DEFAULT 10",
    "ALTER TABLE tournaments ADD COLUMN instagram_url text",
    "ALTER TABLE tournaments ADD COLUMN format_rules text",
    "ALTER TABLE tournaments ADD COLUMN pcf_battle_info text",
    "ALTER TABLE tournaments ADD COLUMN show_tournament integer DEFAULT 1",
    "ALTER TABLE tournaments ADD COLUMN show_referees integer DEFAULT 1",
    "ALTER TABLE tournaments ADD COLUMN show_gallery integer DEFAULT 0",
    "ALTER TABLE tournaments ADD COLUMN gallery_url text",
    "ALTER TABLE tournaments ADD COLUMN public_message text",
    "ALTER TABLE tournaments ADD COLUMN opening_hours text",
    "ALTER TABLE tournaments ADD COLUMN hotel_name text",
    "ALTER TABLE tournaments ADD COLUMN hotel_address text",
    "ALTER TABLE tournaments ADD COLUMN venue_name text",
    "ALTER TABLE tournaments ADD COLUMN venue_address text",
    "ALTER TABLE tournaments ADD COLUMN venue_image text",
    "ALTER TABLE tournaments ADD COLUMN hotel_image text",
    "ALTER TABLE tournaments ADD COLUMN hotel_checkin text",
    "ALTER TABLE tournaments ADD COLUMN hotel_checkout text",
    "ALTER TABLE tournaments ADD COLUMN hotel_accessibility_info text",
    "ALTER TABLE tournaments ADD COLUMN hotel_info text",
    "ALTER TABLE tournaments ADD COLUMN parking_info text",
    "ALTER TABLE tournaments ADD COLUMN accessibility_info text",
    "ALTER TABLE tournaments ADD COLUMN catering_info text",
    "ALTER TABLE tournaments ADD COLUMN award_info text",
    "ALTER TABLE tournaments ADD COLUMN visitor_info text",
    "ALTER TABLE tournaments ADD COLUMN emergency_enabled integer DEFAULT 0",
    "ALTER TABLE tournaments ADD COLUMN single_room_price real DEFAULT 0",
    "ALTER TABLE tournaments ADD COLUMN double_room_price real DEFAULT 0",
    "ALTER TABLE tournaments ADD COLUMN fixed_tournament_costs real DEFAULT 0",
    "ALTER TABLE rooms ADD COLUMN room_type text DEFAULT 'DOUBLE'",
    "ALTER TABLE rooms ADD COLUMN team_id text",
    "ALTER TABLE users ADD COLUMN country text",
    "ALTER TABLE users ADD COLUMN photo text",
    "ALTER TABLE tournaments ADD COLUMN single_room_supplement real DEFAULT 0",
    "ALTER TABLE tournaments ADD COLUMN emergency_message text",
    "ALTER TABLE teams ADD COLUMN delegation_confirmed integer DEFAULT 0",
    "ALTER TABLE teams ADD COLUMN delegation_confirmed_at text",
    "ALTER TABLE teams ADD COLUMN delegation_confirmed_by text",
    "ALTER TABLE teams ADD COLUMN rooms_confirmed integer DEFAULT 0",
    "ALTER TABLE teams ADD COLUMN rooms_confirmed_at text",
    "ALTER TABLE teams ADD COLUMN rooms_confirmed_by text",
    "ALTER TABLE teams ADD COLUMN review_status text DEFAULT 'information_incomplete'",
    "ALTER TABLE teams ADD COLUMN review_snapshot text",
    "ALTER TABLE teams ADD COLUMN team_reviewed_at text",
    "ALTER TABLE teams ADD COLUMN team_reviewed_by text",
    "ALTER TABLE teams ADD COLUMN admin_reviewed_at text",
    "ALTER TABLE teams ADD COLUMN admin_reviewed_by text",
    "ALTER TABLE teams ADD COLUMN review_message text",
    "ALTER TABLE teams ADD COLUMN approved_snapshot text",
    "ALTER TABLE teams ADD COLUMN phone_country_code text DEFAULT '+32'",
    "ALTER TABLE teams ADD COLUMN address_street text",
    "ALTER TABLE teams ADD COLUMN address_number text",
    "ALTER TABLE teams ADD COLUMN address_postal_code text",
    "ALTER TABLE teams ADD COLUMN address_city text",
    "ALTER TABLE teams ADD COLUMN address_country text",
    "ALTER TABLE teams ADD COLUMN expected_delegation_size integer",
    "ALTER TABLE teams ADD COLUMN invoice_requested integer DEFAULT 0",
    "ALTER TABLE teams ADD COLUMN billing_address text",
    "ALTER TABLE teams ADD COLUMN billing_name text",
    "ALTER TABLE teams ADD COLUMN vat_number text",
    "ALTER TABLE teams ADD COLUMN billing_postal_code text",
    "ALTER TABLE teams ADD COLUMN billing_city text",
    "ALTER TABLE teams ADD COLUMN billing_country text",
    "ALTER TABLE teams ADD COLUMN contact_email text",
    "ALTER TABLE teams ADD COLUMN whatsapp text",
    "ALTER TABLE teams ADD COLUMN team_photo text",
    "DROP INDEX IF EXISTS rooms_number_unique",
    "ALTER TABLE teams ADD COLUMN withdrawal_reason text",
    "ALTER TABLE delegation_members ADD COLUMN member_type text DEFAULT 'STAFF'",
    "ALTER TABLE delegation_members ADD COLUMN player_role text",
    "ALTER TABLE delegation_members ADD COLUMN classification_points real",
    "ALTER TABLE delegation_members ADD COLUMN staff_role text",
    "ALTER TABLE delegation_members ADD COLUMN custom_staff_role text",
    "ALTER TABLE delegation_members ADD COLUMN assistant_player_id text",
    "ALTER TABLE delegation_members ADD COLUMN wheelchair_user integer DEFAULT 0",
    "ALTER TABLE organization_contacts ADD COLUMN whatsapp text",
    "ALTER TABLE organization_contacts ADD COLUMN team_id text",
  ]) {
    try { await db().prepare(statement).run(); } catch (error: unknown) {
      if (!/duplicate column|already exists/i.test(String(error instanceof Error ? error.message : error))) throw error;
    }
  }
  await db().prepare("INSERT OR IGNORE INTO app_schema_migrations (name,applied_at) VALUES (?,?)").bind("schedule-v1", now()).run();
  })();
  try { await scheduleSchemaReady; } catch (error) { scheduleSchemaReady = null; throw error; }
}
async function ensureMessagesSchema() {
  for (const statement of [
    "ALTER TABLE messages ADD COLUMN deleted_by_sender integer NOT NULL DEFAULT 0",
    "ALTER TABLE messages ADD COLUMN deleted_by_recipient integer NOT NULL DEFAULT 0",
    "ALTER TABLE messages ADD COLUMN reply_to_message_id text",
  ]) {
    try {
      await db().prepare(statement).run();
    } catch (error: unknown) {
      if (!/duplicate column|already exists/i.test(String(error instanceof Error ? error.message : error))) throw error;
    }
  }
  await db().prepare("CREATE INDEX IF NOT EXISTS idx_messages_reply_to ON messages(reply_to_message_id)").run();
}
async function ensureContactsSchema() {
  if (contactsSchemaReady) return contactsSchemaReady;
  contactsSchemaReady = (async () => {
    await db().prepare("CREATE TABLE IF NOT EXISTS organization_contacts (id text PRIMARY KEY NOT NULL,name text NOT NULL,role text,email text,phone text,whatsapp text,team_id text,emergency integer DEFAULT 0,sort_order integer DEFAULT 0,created_at text NOT NULL,updated_at text NOT NULL)").run();
    for (const statement of [
      "ALTER TABLE organization_contacts ADD COLUMN whatsapp text",
      "ALTER TABLE organization_contacts ADD COLUMN team_id text",
    ]) {
      try { await db().prepare(statement).run(); } catch (error: unknown) {
        if (!/duplicate column|already exists/i.test(String(error instanceof Error ? error.message : error))) throw error;
      }
    }
  })();
  try { await contactsSchemaReady; } catch (error) { contactsSchemaReady = null; throw error; }
}
function groupTeamRooms(rows: any[]) {
  const rooms = new Map<string, { id: string; number: string; capacity: number; room_type: string; members: { id: string; name: string }[] }>();
  for (const row of rows) {
    const room = rooms.get(row.room_id) || {
      id: row.room_id,
      number: row.number,
      capacity: row.capacity,
      room_type: row.room_type,
      members: [] as { id: string; name: string }[],
    };
    if (row.member_id) room.members.push({ id: row.member_id, name: row.member_name });
    rooms.set(row.room_id, room);
  }
  return [...rooms.values()];
}
const REGISTRATION_REVIEW_FIELDS = [
  "id", "name", "address_country", "logo", "contact_person", "contact_email",
  "phone", "whatsapp", "emergency_contact_name", "emergency_contact_phone",
  "invoice_requested", "billing_name", "billing_address", "billing_postal_code",
  "billing_city", "billing_country", "vat_number", "address", "address_street",
  "address_number", "address_postal_code", "address_city", "expected_delegation_size",
];
function makeRegistrationReviewSnapshot(team: any, reviewedAt?: string, reviewedBy?: string) {
  const reviewedTeam = Object.fromEntries(
    REGISTRATION_REVIEW_FIELDS.map((field) => [field, team?.[field] ?? null]),
  );
  return JSON.stringify({
    team: reviewedTeam,
    saved_at: team?.updated_at || null,
    ...(reviewedAt ? { reviewed_at: reviewedAt, reviewed_by: reviewedBy || null } : {}),
  });
}
async function buildTeamReview(teamId: string, prepareSchema = true) {
  await Promise.all([ensureScheduleSchema(), ensureTeamPreparationSchema(), ensureConsentSchema()]);
  await autoFinalizeExpiredDelegation(teamId);
  if (prepareSchema) {
    await Promise.all([ensureScheduleSchema(), ensureFinanceSchema()]);
  }
  const teamPromise = db().prepare("SELECT * FROM teams WHERE id=?").bind(teamId).first();
  const [team, memberResult, roomResult, tournament, settings] = await Promise.all([
    teamPromise,
    db().prepare("SELECT * FROM delegation_members WHERE team_id=? AND COALESCE(role,'')!='REFEREE' AND COALESCE(member_type,'')!='REFEREE' ORDER BY member_type,name").bind(teamId).all(),
    db().prepare("SELECT r.id room_id,r.number,r.capacity,r.room_type,dm.id member_id,dm.name member_name FROM rooms r LEFT JOIN room_assignments ra ON ra.room_id=r.id LEFT JOIN delegation_members dm ON dm.id=ra.member_id AND dm.team_id=? AND COALESCE(dm.role,'')!='REFEREE' AND COALESCE(dm.member_type,'')!='REFEREE' WHERE r.team_id IS NULL OR r.team_id=? ORDER BY r.number,dm.name").bind(teamId, teamId).all(),
    db().prepare("SELECT single_room_supplement,fixed_tournament_costs FROM tournaments WHERE active=1 LIMIT 1").first(),
    db().prepare("SELECT * FROM finance_settings WHERE id='default'").first(),
  ]);
  if (!team) return null;
  const members = memberResult.results as any[];
  const roomRows = roomResult.results as any[];
  const rooms = groupTeamRooms(roomRows);
  const assigned = new Set(rooms.flatMap((room: any) => room.members.map((member: any) => member.id)));
  const unassigned = members.filter((member) => !assigned.has(member.id));
  const unitPrice = 325, singleSupplement = Number(tournament?.single_room_supplement || 0);
  const singleRooms = rooms.filter((room: any) => room.members.length === 1);
  const issues: string[] = [];
  const confirmationIssues: string[] = [];
  for (const member of members) {
    if (member.member_type !== "PLAYER" && member.role !== "PLAYER") continue;
    if (!member.player_role) issues.push(`${member.name} is missing a playing role`);
    const points = Number(member.classification_points);
    if (
      member.classification_points === null ||
      !Number.isFinite(points) ||
      points < 0.5 ||
      points > 4.5 ||
      Math.round(points * 2) !== points * 2
    ) {
      issues.push(`${member.name} is missing valid classification points`);
    }
  }
  if (!members.length) issues.push("Add delegation members");
  if (unassigned.length) issues.push(`${unassigned.length} delegation member(s) have no room assignment`);
  const hasValue = (value: unknown) => String(value || "").trim().length > 0;
  const expectedDelegation = Number(team.expected_delegation_size);
  const validExpectedDelegation = Number.isInteger(expectedDelegation) && expectedDelegation >= 1 && expectedDelegation <= 16;
  if (!hasValue(team.contact_person) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(team.contact_email || "")) || !validExpectedDelegation) issues.push("Complete the required team contact email and delegation size");
  if (!hasValue(team.name)) confirmationIssues.push("Add your team name");
  if (!hasValue(team.address_country)) confirmationIssues.push("Choose your team country");
  if (!hasValue(team.logo)) confirmationIssues.push("Add your team logo");
  if (!hasValue(team.contact_person) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(team.contact_email || ""))) confirmationIssues.push("Add a team contact name and valid email address");
  if (!validExpectedDelegation) confirmationIssues.push("Choose an expected delegation size from 1 to 16");
  const participantSubtotal = members.length * unitPrice, accommodationSupplement = singleRooms.length * singleSupplement, total = participantSubtotal, depositPercentage = 30;
  const deposit = FIXED_DEPOSIT, balance = roundMoney(Math.max(0, total - deposit));
  const assistants = members.filter((member: any) => member.member_type === "ASSISTANT" || member.role === "ASSISTANT");
  return { team, members, rooms, unassigned, issues, confirmationIssues, settings, delegation: { status: team.delegation_status || "Draft", confirmedAt: team.delegation_confirmed_at || null, assistantCount: assistants.length, assignedAssistants: assistants.filter((member: any) => !Number(member.unassigned_assistant || 0)).length, unassignedAssistants: assistants.filter((member: any) => Number(member.unassigned_assistant || 0)).length }, pricing: { unitPrice, singleSupplement, singleRoomCount: singleRooms.length, participantSubtotal, accommodationSupplement, total: roundMoney(total), depositPercentage, deposit, balance, depositPaid: 0 } };
}
async function buildOnboardingStatus(teamId: string) {
  const [review, invoiceResult, paymentResult] = await Promise.all([
    buildTeamReview(teamId, false),
    db().prepare("SELECT id,invoice_type,due_at FROM invoices WHERE team_id=? AND status!='cancelled' ORDER BY issued_at").bind(teamId).all(),
    db().prepare("SELECT invoice_id,amount FROM finance_payments WHERE team_id=?").bind(teamId).all(),
  ]);
  if (!review) return null;
  const team: any = review.team;
  const invoices = invoiceResult.results as any[];
  const payments = paymentResult.results as any[];
  const deposit = invoices.find((item) => item.invoice_type === "DEPOSIT");
  const balance = invoices.find((item) => item.invoice_type === "BALANCE");
  const depositPaid = payments.filter((item) => item.invoice_id === deposit?.id).reduce((sum, item) => sum + Number(item.amount || 0), 0);
  const balancePaid = payments.filter((item) => item.invoice_id === balance?.id).reduce((sum, item) => sum + Number(item.amount || 0), 0);
  const depositDone = depositPaid >= 1560;
  const balanceOpen = depositDone && Boolean(balance) && team.delegation_status === "Confirmed";
  const balanceDue = roundMoney(Math.max(0, review.pricing.total - depositPaid));
  const balanceDone = balanceOpen && (balanceDue === 0 || balancePaid >= balanceDue);
  const complete = review.confirmationIssues.length === 0;
  // A team that can access this portal has already passed the internal
  // registration, selection and invitation stages. Those stages are not part
  // of the team-facing onboarding journey.
  const selected = true;
  const portal = true;
  const hasValue = (value: unknown) => String(value || "").trim().length > 0;
  const expectedDelegation = Number(team.expected_delegation_size);
  const validExpectedDelegation = Number.isInteger(expectedDelegation) && expectedDelegation >= 1 && expectedDelegation <= 16;
  const setupDone = hasValue(team.name) && hasValue(team.address_country) && hasValue(team.logo) && hasValue(team.contact_person) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(team.contact_email || "")) && validExpectedDelegation;
  const delegationDone = team.delegation_status === "Confirmed";
  const assistantDetailsComplete = team.delegation_status === "Confirmed" && review.members.filter((member: any) => member.member_type === "ASSISTANT" || member.role === "ASSISTANT").every((member: any) => !Number(member.unassigned_assistant || 0) && Boolean(member.name && member.dob));
  const roomsDone = review.unassigned.length === 0 && review.members.length > 0;
  const needsMissing = review.members.filter(
    (member: any) => !hasValue(member.dietary) || !hasValue(member.accessibility_needs),
  ).length;
  const preparationDone = Boolean(
    roomsDone &&
    hasValue(team.emergency_contact_name) &&
    hasValue(team.emergency_contact_phone) &&
    review.members.length &&
    needsMissing === 0
  );
  const delegationDraftDone = review.members.length > 0 && review.members.every((member: any) =>
    Number(member.unassigned_assistant || 0) || member.member_type !== "PLAYER" || Boolean(member.player_role && member.classification_points !== null && Number.isFinite(Number(member.classification_points)) && Number(member.classification_points) >= 0.5 && Number(member.classification_points) <= 4.5 && Math.round(Number(member.classification_points) * 2) === Number(member.classification_points) * 2),
  );
  const stages = [
    { key: "registration", label: "Registration", done: true, state: "completed" },
    { key: "selection", label: "Selection", done: selected, state: selected ? "completed" : "current" },
    { key: "portal", label: "Portal activated", done: portal, state: portal ? "completed" : "current" },
    { key: "setup", label: "Team setup", done: setupDone, state: setupDone ? "completed" : "current" },
    { key: "delegation", label: "Draft delegation details", done: delegationDraftDone, state: delegationDraftDone ? "completed" : setupDone ? "current" : "upcoming" },
    { key: "rooms", label: "Rooms", done: roomsDone, state: roomsDone ? "completed" : delegationDone ? "current" : "upcoming" },
    { key: "registration_review", label: "Registration review", done: team.review_status === "approved_payment_open", state: team.review_status === "approved_payment_open" ? "completed" : team.review_status === "awaiting_admin" || team.review_status === "changes_requested" || complete ? "current" : "upcoming" },
    { key: "deposit", label: "Deposit", done: depositDone, state: depositDone ? "completed" : "current" },
    { key: "final_delegation", label: "Final Delegation List · 15 February", done: team.delegation_status === "Confirmed", state: team.delegation_status === "Confirmed" ? "completed" : depositDone ? "current" : "upcoming" },
    { key: "balance", label: "Remaining balance", done: balanceDone, state: balanceDone ? "completed" : balanceOpen ? "current" : "upcoming" },
    { key: "assistant_details", label: "Assistant details · 31 March", done: assistantDetailsComplete, state: assistantDetailsComplete ? "completed" : team.delegation_status === "Confirmed" ? "current" : "upcoming" },
    { key: "preparation", label: "Final preparation", done: preparationDone, state: preparationDone ? "completed" : balanceDone ? "current" : "upcoming" },
  ];
  const ready = balanceDone && complete && preparationDone && assistantDetailsComplete && team.delegation_status === "Confirmed" && team.review_status === "approved_payment_open";
  stages.push({ key: "ready", label: "Tournament Ready", done: ready, state: ready ? "completed" : "upcoming" });
  const nextKey = ready ? "ready" : !setupDone ? "setup" : !depositDone ? "deposit" : team.delegation_status !== "Confirmed" ? "final_delegation" : !balanceDone ? "balance" : !assistantDetailsComplete ? "assistant_details" : !preparationDone ? "preparation" : team.review_status !== "approved_payment_open" ? "registration_review" : "ready";
  focusOnboardingStage(stages, nextKey);
  if (!depositDone) {
    const depositStage = stages.find((stage) => stage.key === "deposit");
    if (depositStage) depositStage.state = "current";
  }
  const current = stages.find((stage) => stage.state === "current") || stages.find((stage) => !stage.done) || stages[stages.length - 1];
    const action = nextKey === "ready" ? "Tournament onboarding is complete" : nextKey === "deposit" ? "Pay the fixed €1,560 deposit by 1 February. You can finish your delegation later; it locks automatically after 15 February." : nextKey === "final_delegation" ? team.delegation_status === "Pending Approval" ? "The locked delegation needs an administrator review" : "Keep your Final Delegation List up to date; it locks automatically after 15 February 2027" : nextKey === "balance" ? balanceOpen ? `Pay the confirmed remaining balance of ${fmtMoneyServer(balanceDue)} by 1 March 2027` : "Remaining balance payment is being prepared" : nextKey === "assistant_details" ? "Complete assistant details by 31 March 2027" : nextKey === "preparation" ? "Complete room assignments, emergency contact and individual needs by 31 March 2027" : nextKey === "registration_review" ? team.review_status === "awaiting_admin" ? "Your saved details are available for admin review. Continue with other steps; no separate submission is needed." : team.review_status === "changes_requested" ? "Update the requested team details and save. The admin will see the latest version." : "The admin can review your latest saved team details at any time." : nextKey === "setup" ? "Complete your team details to continue" : "Complete the missing team information";
  return { team: { id: team.id, name: team.name }, status: team.review_status, stages, current: current.label, action, delegation: review.delegation, review: { issues: review.issues.length, members: review.members.length, unassigned: review.unassigned.length, needsMissing }, payment: { deposit: 1560, paid: depositPaid, total: review.pricing.total, due: deposit?.due_at || null, balance: roundMoney(Math.max(0, review.pricing.total - depositPaid)), balancePaid } };
}
async function buildOnboardingStatuses(teamIds: string[]) {
  if (!teamIds.length) return [];
  await Promise.all([ensureFinanceSchema(), ensureTeamPreparationSchema()]);
  await ensureConsentSchema();
  await Promise.all(teamIds.map((teamId) => autoFinalizeExpiredDelegation(teamId)));
  const placeholders = teamIds.map(() => "?").join(",");
  const [teamRows, memberRows, assignmentRows, invoiceRows, paymentRows] = await Promise.all([
    db().prepare(`SELECT * FROM teams WHERE id IN (${placeholders}) ORDER BY name`).bind(...teamIds).all(),
    db().prepare(`SELECT id,team_id,name,role,member_type,player_role,classification_points,dietary,accessibility_needs,dob,unassigned_assistant FROM delegation_members WHERE team_id IN (${placeholders}) AND COALESCE(role,'')!='REFEREE' AND COALESCE(member_type,'')!='REFEREE' ORDER BY team_id,member_type,name`).bind(...teamIds).all(),
    db().prepare(`SELECT ra.member_id,dm.team_id FROM room_assignments ra JOIN delegation_members dm ON dm.id=ra.member_id WHERE dm.team_id IN (${placeholders}) AND COALESCE(dm.role,'')!='REFEREE' AND COALESCE(dm.member_type,'')!='REFEREE'`).bind(...teamIds).all(),
    db().prepare(`SELECT id,team_id,invoice_type,total_amount,due_at,status FROM invoices WHERE team_id IN (${placeholders}) AND status!='cancelled' ORDER BY issued_at`).bind(...teamIds).all(),
    db().prepare(`SELECT invoice_id,team_id,amount FROM finance_payments WHERE team_id IN (${placeholders})`).bind(...teamIds).all(),
  ]);
  const membersByTeam = new Map<string, any[]>(), assignedByTeam = new Map<string, Set<string>>(), invoicesByTeam = new Map<string, any[]>(), paymentsByInvoice = new Map<string, number>();
  for (const member of memberRows.results as any[]) (membersByTeam.get(member.team_id) || (membersByTeam.set(member.team_id, []), membersByTeam.get(member.team_id)!)).push(member);
  for (const assignment of assignmentRows.results as any[]) {
    (assignedByTeam.get(assignment.team_id) || (assignedByTeam.set(assignment.team_id, new Set()), assignedByTeam.get(assignment.team_id)!)).add(assignment.member_id);
  }
  for (const invoice of invoiceRows.results as any[]) (invoicesByTeam.get(invoice.team_id) || (invoicesByTeam.set(invoice.team_id, []), invoicesByTeam.get(invoice.team_id)!)).push(invoice);
  for (const payment of paymentRows.results as any[]) paymentsByInvoice.set(payment.invoice_id, roundMoney((paymentsByInvoice.get(payment.invoice_id) || 0) + Number(payment.amount || 0)));
  const unitPrice = 325;
  return (teamRows.results as any[]).map((team) => {
    const members = membersByTeam.get(team.id) || [], assigned = assignedByTeam.get(team.id) || new Set<string>(), unassigned = members.filter((member) => !assigned.has(member.id));
    const memberIssues = members.filter((member) => {
      if (member.member_type !== "PLAYER" && member.role !== "PLAYER") return false;
      const points = Number(member.classification_points);
      return (
        !member.player_role ||
        member.classification_points === null ||
        !Number.isFinite(points) ||
        points < 0.5 ||
        points > 4.5 ||
        Math.round(points * 2) !== points * 2
      );
    });
    const issues = [...memberIssues];
    const hasValue = (value: unknown) => String(value || "").trim().length > 0;
    const expectedDelegation = Number(team.expected_delegation_size);
    const validExpectedDelegation = Number.isInteger(expectedDelegation) && expectedDelegation >= 1 && expectedDelegation <= 16;
    const confirmationIssues: unknown[] = [];
    if (!hasValue(team.name)) confirmationIssues.push({});
    if (!hasValue(team.address_country)) confirmationIssues.push({});
    if (!hasValue(team.logo)) confirmationIssues.push({});
    if (!hasValue(team.contact_person) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(team.contact_email || ""))) confirmationIssues.push({});
    if (!validExpectedDelegation) confirmationIssues.push({});
    if (!members.length) issues.push({});
    if (!hasValue(team.contact_person) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(team.contact_email || "")) || !validExpectedDelegation) issues.push({});
    const total = roundMoney(members.length * unitPrice), depositAmount = 1560;
    const invoices = invoicesByTeam.get(team.id) || [], deposit = invoices.find((item) => item.invoice_type === "DEPOSIT"), balance = invoices.find((item) => item.invoice_type === "BALANCE");
    const depositPaid = Number(paymentsByInvoice.get(deposit?.id) || 0), balancePaid = Number(paymentsByInvoice.get(balance?.id) || 0), depositTotal = depositAmount, balanceTotal = roundMoney(Math.max(0, total - depositPaid));
    const teamInvoices = invoicesByTeam.get(team.id) || [], totalInvoiced = roundMoney(teamInvoices.reduce((sum, invoice) => sum + Number(invoice.total_amount || 0), 0)), totalPaid = roundMoney(teamInvoices.reduce((sum, invoice) => sum + Number(paymentsByInvoice.get(invoice.id) || 0), 0));
    const depositDone = depositPaid >= 1560, balanceOpen = depositDone && Boolean(balance) && team.delegation_status === "Confirmed", balanceDone = balanceOpen && (balanceTotal === 0 || balancePaid >= balanceTotal);
    const setupDone = hasValue(team.name) && hasValue(team.address_country) && hasValue(team.logo) && hasValue(team.contact_person) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(team.contact_email || "")) && validExpectedDelegation, delegationDraftDone = members.length > 0 && memberIssues.length === 0, delegationDone = team.delegation_status === "Confirmed", assistantDetailsComplete = team.delegation_status === "Confirmed" && members.filter((member) => member.member_type === "ASSISTANT" || member.role === "ASSISTANT").every((member) => !Number(member.unassigned_assistant || 0) && Boolean(member.name && member.dob)), roomsDone = unassigned.length === 0 && members.length > 0, complete = confirmationIssues.length === 0;
    const needsMissing = members.filter((member) => !hasValue(member.dietary) || !hasValue(member.accessibility_needs)).length;
    const emergencyContactMissing = !hasValue(team.emergency_contact_name) || !hasValue(team.emergency_contact_phone);
    const preparationDone = Boolean(roomsDone && !emergencyContactMissing && members.length && needsMissing === 0);
    const stages = [
      { key: "registration", label: "Registration", done: true, state: "completed" },
      { key: "selection", label: "Selection", done: true, state: "completed" },
      { key: "portal", label: "Portal activated", done: true, state: "completed" },
      { key: "setup", label: "Team setup", done: setupDone, state: setupDone ? "completed" : "current" },
      { key: "delegation", label: "Draft delegation details", done: delegationDraftDone, state: delegationDraftDone ? "completed" : setupDone ? "current" : "upcoming" },
      { key: "rooms", label: "Rooms", done: roomsDone, state: roomsDone ? "completed" : delegationDone ? "current" : "upcoming" },
      { key: "registration_review", label: "Registration review", done: team.review_status === "approved_payment_open", state: team.review_status === "approved_payment_open" ? "completed" : team.review_status === "awaiting_admin" || team.review_status === "changes_requested" || complete ? "current" : "upcoming" },
      { key: "deposit", label: "Deposit", done: depositDone, state: depositDone ? "completed" : "current" },
      { key: "final_delegation", label: "Final Delegation List · 15 February", done: team.delegation_status === "Confirmed", state: team.delegation_status === "Confirmed" ? "completed" : depositDone ? "current" : "upcoming" },
      { key: "balance", label: "Remaining balance", done: balanceDone, state: balanceDone ? "completed" : balanceOpen ? "current" : "upcoming" },
      { key: "assistant_details", label: "Assistant details · 31 March", done: assistantDetailsComplete, state: assistantDetailsComplete ? "completed" : team.delegation_status === "Confirmed" ? "current" : "upcoming" },
      { key: "preparation", label: "Final preparation", done: preparationDone, state: preparationDone ? "completed" : balanceDone ? "current" : "upcoming" },
    ];
    const ready = balanceDone && complete && preparationDone && assistantDetailsComplete && team.delegation_status === "Confirmed" && team.review_status === "approved_payment_open";
    stages.push({ key: "ready", label: "Tournament Ready", done: ready, state: ready ? "completed" : "upcoming" });
    const nextKey = ready ? "ready" : !setupDone ? "setup" : !depositDone ? "deposit" : team.delegation_status !== "Confirmed" ? "final_delegation" : !balanceDone ? "balance" : !assistantDetailsComplete ? "assistant_details" : !preparationDone ? "preparation" : team.review_status !== "approved_payment_open" ? "registration_review" : "ready";
    focusOnboardingStage(stages, nextKey);
    if (!depositDone) {
      const depositStage = stages.find((stage) => stage.key === "deposit");
      if (depositStage) depositStage.state = "current";
    }
    const current = stages.find((stage) => stage.state === "current") || stages.find((stage) => !stage.done) || stages[stages.length - 1];
    const action = nextKey === "ready" ? "Tournament onboarding is complete" : nextKey === "deposit" ? "Pay the fixed €1,560 deposit by 1 February. You can finish your delegation later; it locks automatically after 15 February 2027." : nextKey === "final_delegation" ? team.delegation_status === "Pending Approval" ? "The locked delegation needs an administrator review" : "Keep your Final Delegation List up to date; it locks automatically after 15 February 2027" : nextKey === "balance" ? balanceOpen ? `Pay the confirmed remaining balance of ${fmtMoneyServer(balanceTotal)} by 1 March 2027` : "Remaining balance payment is being prepared" : nextKey === "assistant_details" ? "Complete assistant details by 31 March 2027" : nextKey === "preparation" ? "Complete room assignments, emergency contact and individual needs by 31 March 2027" : nextKey === "registration_review" ? team.review_status === "awaiting_admin" ? "Your saved details are available for admin review. Continue with other steps; no separate submission is needed." : team.review_status === "changes_requested" ? "Update the requested team details and save. The admin will see the latest version." : "The admin can review your latest saved team details at any time." : nextKey === "setup" ? "Complete your team setup" : nextKey === "delegation" ? "Complete your draft delegation details" : nextKey === "rooms" ? "Assign delegation members to rooms" : "Complete the missing team information";
    return { team: { id: team.id, name: team.name }, status: team.review_status, stages, current: current.label, action, delegation: { status: team.delegation_status || "Draft", confirmedSize: team.confirmed_delegation_size, players: members.filter((member) => member.member_type === "PLAYER" || member.role === "PLAYER").length, assignedAssistants: members.filter((member) => (member.member_type === "ASSISTANT" || member.role === "ASSISTANT") && !Number(member.unassigned_assistant || 0)).length, unassignedAssistants: members.filter((member) => (member.member_type === "ASSISTANT" || member.role === "ASSISTANT") && Number(member.unassigned_assistant || 0)).length }, review: { issues: issues.length, members: members.length, unassigned: unassigned.length, needsMissing, emergencyContactMissing }, payment: { deposit: depositTotal, paid: depositPaid, overpayment: roundMoney(Math.max(0, depositPaid - total)), total, due: deposit?.due_at || null, balance: balanceTotal, balancePaid, totalInvoiced, totalPaid } };
  });
}
const fmtMoneyServer = (value: number) => `€${value.toFixed(2)}`;
function simplePdf(lines: string[]) {
  const clean = (value: string) => value.normalize("NFKD").replace(/[^\x20-\x7E]/g, "").replace(/([\\()])/g, "\\$1"),
    pages: string[][] = [];
  for (let i = 0; i < lines.length; i += 42) pages.push(lines.slice(i, i + 42));
  const objects: string[] = ["", "<< /Type /Catalog /Pages 2 0 R >>", ""];
  const pageIds: number[] = [];
  pages.forEach((page) => {
    const pageId = objects.length, contentId = pageId + 1;
    pageIds.push(pageId);
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${contentId + 1} 0 R >> >> /Contents ${contentId} 0 R >>`);
    const stream = `BT /F1 18 Tf 48 790 Td (${clean(page[0] || "PCF BATTLE")}) Tj /F1 10 Tf 0 -28 Td 15 TL ${page.slice(1).map((line, index) => `${index ? "T* " : ""}(${clean(line)}) Tj`).join(" ")} ET`;
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  });
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (let i = 1; i < objects.length; i++) { offsets[i] = pdf.length; pdf += `${i} 0 obj\n${objects[i]}\nendobj\n`; }
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length}\n0000000000 65535 f \n${offsets.slice(1).map((offset) => `${String(offset).padStart(10, "0")} 00000 n `).join("\n")}\ntrailer << /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(pdf);
}
function acceptsMutation(req: NextRequest) {
  const origin = req.headers.get("origin"),
    fetchSite = req.headers.get("sec-fetch-site"),
    expectedOrigin = new URL(req.url).origin;
  if (fetchSite === "cross-site") return false;
  if (origin) return origin === expectedOrigin;
  const referer = req.headers.get("referer");
  if (referer) {
    try {
      return new URL(referer).origin === expectedOrigin;
    } catch {
      return false;
    }
  }
  // Modern same-origin fetches carry Fetch Metadata even when Origin is absent.
  // Reject ambiguous browser requests rather than treating a missing Origin as trusted.
  return fetchSite === "same-origin";
}

function normalizeIban(value: unknown) {
  return String(value || "").replace(/\s+/g, "").toUpperCase();
}
function isValidIban(value: string) {
  if (value.length < 15 || value.length > 34 || !/^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(value)) return false;
  const rearranged = value.slice(4) + value.slice(0, 4);
  let remainder = 0;
  for (const character of rearranged) {
    const digits = character >= "A" && character <= "Z" ? String(character.charCodeAt(0) - 55) : character;
    for (const digit of digits) remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1;
}
function clientAddress(req: NextRequest) {
  const forwarded = req.headers.get("x-forwarded-for");
  const value = req.headers.get("cf-connecting-ip") || req.headers.get("x-real-ip") || forwarded?.split(",").at(-1)?.trim() || `unknown:${(req.headers.get("user-agent") || "").slice(0, 96)}`;
  return value.slice(0, 128);
}
const scheduleMinutes = (value: unknown, fallback = 15) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.min(180, Math.round(n)) : fallback;
};
const scheduleTime = (value: unknown) => {
  if (typeof value !== "string" || !/^\d{2}:\d{2}$/.test(value)) return null;
  const minutes = timeToMinutes(value);
  return minutes >= 0 && minutes < 24 * 60 ? minutes : null;
};
async function validateScheduleItems(tournamentId: string, proposed: ScheduleProposal[]) {
  const tournament = await db().prepare("SELECT schedule_min_rest_minutes, schedule_changeover_minutes FROM tournaments WHERE id=?").bind(tournamentId).first<{ schedule_min_rest_minutes?: number; schedule_changeover_minutes?: number }>();
  const minimumRest = Math.max(0, Number(tournament?.schedule_min_rest_minutes ?? 10));
  const rows = (await db().prepare("SELECT si.*,m.home_team_id,m.away_team_id,m.referee_ids FROM schedule_items si LEFT JOIN matches m ON m.id=si.match_id WHERE si.tournament_id=? AND si.active=1").bind(tournamentId).all()).results as unknown as ScheduleRecord[];
  const byId = new Map(rows.map((row) => [row.id, row]));
  for (const item of proposed) if (item.id && byId.has(item.id)) byId.set(item.id, { ...byId.get(item.id), ...item } as ScheduleRecord);
  const conflicts: { type: string; item_ids: string[]; message: string }[] = [];
  const lanes = new Map<string, ScheduledEntry[]>();
  const resources = new Map<string, ScheduledEntry[]>();
  for (const item of byId.values()) {
    if (!item.match_date || !item.start_time) {
      conflicts.push({ type: "missing_time", item_ids: [item.id], message: `${item.label || item.match_id || "Schedule item"} needs a date and time` });
      continue;
    }
    const start = scheduleTime(item.start_time);
    if (start === null) {
      conflicts.push({ type: "invalid_time", item_ids: [item.id], message: `Invalid start time for ${item.label || item.match_id || "schedule item"}` });
      continue;
    }
    const end = start + scheduleMinutes(item.duration_minutes, item.item_type === "break" ? 15 : 40);
    const laneKey = `${item.match_date}|${item.court || "unassigned"}`;
    if (!lanes.has(laneKey)) lanes.set(laneKey, []);
    lanes.get(laneKey)!.push({ item, start, end });
    if (item.item_type === "match") {
      let refs: string[] = [];
      try { refs = Array.isArray(item.referee_ids) ? item.referee_ids : JSON.parse(item.referee_ids || "[]"); } catch {}
      for (const resource of [...new Set([item.home_team_id, item.away_team_id, ...refs].filter(Boolean))]) {
        const key = `${item.match_date}|${resource}`;
        if (!resources.has(key)) resources.set(key, []);
        resources.get(key)!.push({ item, start, end });
      }
    }
  }
  const checkOverlaps = (groups: Map<string, ScheduledEntry[]>, type: string, label: (entry: ScheduledEntry) => string, gap = 0) => {
    for (const entries of groups.values()) {
      entries.sort((a, b) => a.start - b.start);
      for (let i = 1; i < entries.length; i++) if (entries[i].item.id !== entries[i - 1].item.id && entries[i].start < entries[i - 1].end + gap) {
        const a = entries[i - 1], b = entries[i];
        conflicts.push({ type, item_ids: [a.item.id, b.item.id], message: `${label(b)} overlaps ${label(a)}` });
      }
    }
  };
  checkOverlaps(lanes, "court_overlap", (entry) => entry.item.label || entry.item.match_id || "schedule item");
  checkOverlaps(resources, "resource_overlap", (entry) => entry.item.label || entry.item.match_id || "match", minimumRest);
  return conflicts;
}
const resources: Record<string, string[]> = {
  tournaments: [
    "name",
    "start_date",
    "end_date",
    "city",
    "country",
    "active",
    "registration_mode",
    "registration_enabled",
    "live_enabled",
    "show_tournament",
    "show_referees",
    "emergency_enabled",
    "emergency_message",
    "show_livestream",
    "livestream_url",
    "show_teams",
    "show_matches",
    "show_standings",
    "show_brackets",
    "show_statistics",
    "show_about",
    "show_gallery",
    "gallery_url",
    "instagram_url",
    "public_message",
    "opening_hours",
    "hotel_name",
    "hotel_address",
    "hotel_checkin",
    "hotel_checkout",
    "hotel_accessibility_info",
    "hotel_info",
    "venue_name",
    "venue_address",
    "parking_info",
    "accessibility_info",
    "catering_info",
    "format_rules",
    "pcf_battle_info",
    "award_info",
    "visitor_info",
    "chatbot_knowledge",
    "match_duration_minutes",
    "schedule_half_duration_minutes",
    "schedule_start_time",
    "schedule_changeover_minutes",
    "schedule_min_rest_minutes",
    "halftime_duration_minutes",
    "scoreboard_background",
    "scoreboard_accent",
    "scoreboard_logo_scale",
    "scoreboard_show_sponsors",
    "fixed_tournament_costs",
    "single_room_supplement",
  ],
  preregistrations: ["tournament_id", "club_name", "email"],
  teams: [
    "name",
    "contact_person",
    "color",
    "logo",
    "team_photo",
    "phone",
    "phone_country_code",
    "address",
    "address_street",
    "address_number",
    "address_postal_code",
    "address_city",
    "address_country",
    "website",
    "group_id",
    "expected_delegation_size",
    "emergency_contact_name",
    "emergency_contact_phone",
    "invoice_requested",
    "billing_address",
    "billing_name",
    "vat_number",
    "billing_postal_code",
    "billing_city",
    "billing_country",
    "contact_email",
    "whatsapp",
    "withdrawal_reason",
  ],
  matches: [
    "tournament_id",
    "home_team_id",
    "away_team_id",
    "home_score",
    "away_score",
    "status",
    "confirmed",
    "court",
    "match_date",
    "start_time",
    "referee_ids",
    "group_id",
    "period",
    "clock",
    "clock_running",
    "clock_started_at",
    "scoreboard_mode",
    "version",
  ],
  groups: ["tournament_id", "name", "team_ids"],
  delegation_members: [
    "team_id",
    "name",
    "role",
    "member_type",
    "player_role",
    "classification_points",
    "staff_role",
    "custom_staff_role",
    "dob",
    "dietary",
    "accessibility_needs",
    "notes",
    "number",
    "photo",
    "privacy_consent",
    "photo_consent",
    "emergency_contact",
    "assistant_player_id",
    "wheelchair_user",
    "unassigned_assistant",
  ],
  rooms: ["number", "capacity", "price", "locked", "team_id"],
  payments: [
    "team_id",
    "amount",
    "description",
    "status",
    "due_date",
    "last_reminder_at",
    "notes",
  ],
  links: [
    "title",
    "url",
    "dark_url",
    "target_url",
    "description",
    "category",
    "sort_order",
    "active",
  ],
  users: [
    "email",
    "password",
    "role",
    "name",
    "team_id",
    "country",
    "photo",
    "active",
  ],
  invites: ["code", "team_id", "recipient_email", "used", "expires_at"],
  brackets: ["active", "mode", "data"],
  schedule_items: ["tournament_id", "item_type", "match_id", "label", "match_date", "start_time", "duration_minutes", "court", "sort_order", "active"],
};
const mapName = (s: string) => (s === "delegation" ? "delegation_members" : s);
async function sha(s: string) {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(h)]
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("");
}
const hex = (b: Uint8Array) =>
  [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
function constantTimeHexEqual(actual: string, expected: string) {
  if (!/^[a-f0-9]+$/i.test(actual) || !/^[a-f0-9]+$/i.test(expected) || actual.length !== expected.length) return false;
  let difference = 0;
  for (let index = 0; index < actual.length; index++)
    difference |= actual.charCodeAt(index) ^ expected.charCodeAt(index);
  return difference === 0;
}
// Current hashes carry their work factor so it can be increased without invalidating
// existing credentials. Legacy three-part hashes remain verifiable and are upgraded
// after the next successful sign-in.
const PBKDF2_ITERATIONS = 600000;
const LEGACY_PBKDF2_ITERATIONS = 100000;
const CURRENT_PBKDF2_PREFIX = `pbkdf2$${PBKDF2_ITERATIONS}$`;
const DUMMY_PASSWORD_HASH = `${CURRENT_PBKDF2_PREFIX}${"00".repeat(16)}$${"00".repeat(32)}`;
async function hashPassword(password: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16)),
    key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(password),
      "PBKDF2",
      false,
      ["deriveBits"],
    ),
    bits = await crypto.subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-256", salt, iterations: PBKDF2_ITERATIONS },
      key,
      256,
    );
  return `${CURRENT_PBKDF2_PREFIX}${hex(salt)}$${hex(new Uint8Array(bits))}`;
}
async function verifyPassword(password: string, stored: string) {
  if (!stored.startsWith("pbkdf2$")) return constantTimeHexEqual(await sha(password), stored);
  const parts = stored.split("$");
  const versioned = parts.length === 4;
  const iterations = versioned ? Number(parts[1]) : LEGACY_PBKDF2_ITERATIONS;
  const saltHex = versioned ? parts[2] : parts[1];
  const want = versioned ? parts[3] : parts[2];
  // Reject malformed/hostile stored values rather than allowing attacker-controlled
  // iteration counts or oversized salts to consume unbounded CPU.
  if (!Number.isInteger(iterations) || iterations < LEGACY_PBKDF2_ITERATIONS || iterations > PBKDF2_ITERATIONS ||
      !/^[a-f0-9]{32}$/i.test(saltHex || "") || !/^[a-f0-9]{64}$/i.test(want || "")) return false;
  const salt = new Uint8Array((saltHex.match(/.{2}/g) || []).map((x) => parseInt(x, 16)));
  const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(password),
      "PBKDF2",
      false,
      ["deriveBits"],
    ),
    bits = await crypto.subtle.deriveBits(
      { name: "PBKDF2", hash: "SHA-256", salt, iterations },
      key,
      256,
    );
  return constantTimeHexEqual(hex(new Uint8Array(bits)), want.toLowerCase());
}
function encodeBase32(bytes: Uint8Array) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0, value = 0, result = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) { result += alphabet[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits) result += alphabet[(value << (5 - bits)) & 31];
  return result;
}
function decodeBase32(value: string) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567", clean = value.replace(/=+$/g, "").toUpperCase();
  if (!clean || !/^[A-Z2-7]+$/.test(clean)) return null;
  let bits = 0, buffer = 0;
  const result: number[] = [];
  for (const character of clean) {
    buffer = (buffer << 5) | alphabet.indexOf(character);
    bits += 5;
    if (bits >= 8) { result.push((buffer >>> (bits - 8)) & 255); bits -= 8; }
  }
  return new Uint8Array(result);
}
async function mfaEncryptionKey() {
  const secret = String(runtimeEnv.SESSION_SECRET || "");
  if (secret.trim().length < 32) throw new Error("SESSION_SECRET must contain at least 32 characters");
  const material = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new TextEncoder().encode("PCF BATTLE MFA key v1"), info: new TextEncoder().encode("TOTP secret encryption") },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}
async function encryptTotpSecret(secret: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await mfaEncryptionKey(), new TextEncoder().encode(secret));
  return `v1$${hex(iv)}$${hex(new Uint8Array(ciphertext))}`;
}
async function decryptTotpSecret(stored: string) {
  let version: string | undefined, ivHex: string | undefined, cipherHex: string | undefined;
  const parts = stored.split("$");
  if (parts.length === 3) [version, ivHex, cipherHex] = parts;
  else if (stored.startsWith("v1")) {
    // Older MFA builds omitted separators when storing the encrypted value.
    // Keep those existing authenticator secrets usable during the format migration.
    const compact = stored.slice(2);
    version = "v1";
    ivHex = compact.slice(0, 24);
    cipherHex = compact.slice(24);
  }
  if (version !== "v1" || !/^[a-f0-9]{24}$/i.test(ivHex || "") || !/^[a-f0-9]{64,}$/i.test(cipherHex || "")) throw new Error("Stored MFA secret is invalid");
  const iv = new Uint8Array((ivHex.match(/.{2}/g) || []).map((part) => parseInt(part, 16)));
  const ciphertext = new Uint8Array((cipherHex.match(/.{2}/g) || []).map((part) => parseInt(part, 16)));
  const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, await mfaEncryptionKey(), ciphertext);
  return new TextDecoder().decode(plaintext);
}
async function totpCounterForCode(secret: string, code: string, lastCounter = -1) {
  const keyBytes = decodeBase32(secret);
  if (!keyBytes || !/^\d{6}$/.test(code)) return null;
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const currentCounter = Math.floor(Date.now() / 30000);
  for (const counter of [currentCounter, currentCounter - 1, currentCounter + 1]) {
    if (counter <= lastCounter || counter < 0) continue;
    const message = new Uint8Array(8);
    let remaining = BigInt(counter);
    for (let index = 7; index >= 0; index--) { message[index] = Number(remaining & 255n); remaining >>= 8n; }
    const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, message));
    const offset = digest[digest.length - 1] & 15;
    const binary = ((digest[offset] & 127) << 24) | (digest[offset + 1] << 16) | (digest[offset + 2] << 8) | digest[offset + 3];
    if (String(binary % 1000000).padStart(6, "0") === code) return counter;
  }
  return null;
}
function normalizeRecoveryCode(value: string) { return value.replace(/[^a-f0-9]/gi, "").toUpperCase(); }
function createRecoveryCodes() {
  return Array.from({ length: 10 }, () => {
    const bytes = crypto.getRandomValues(new Uint8Array(10)), raw = hex(bytes).toUpperCase();
    return raw.match(/.{1,5}/g)!.join("-");
  });
}
function pack(v: unknown) {
  const bytes = new TextEncoder().encode(JSON.stringify(v));
  return btoa(String.fromCharCode(...bytes)).replace(/=/g, "");
}
let sessionSigningKey: Promise<CryptoKey> | null = null;
function getSessionSigningKey() {
  if (!sessionSigningKey) {
    const secret = String(runtimeEnv.SESSION_SECRET || "");
    if (secret.trim().length < 32) throw new Error("SESSION_SECRET must contain at least 32 characters");
    sessionSigningKey = crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign", "verify"],
    ).catch((error) => {
      sessionSigningKey = null;
      throw error;
    });
  }
  return sessionSigningKey;
}
async function sign(payload: string) {
  const key = await getSessionSigningKey();
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return hex(new Uint8Array(sig));
}
async function verifySignature(payload: string, signature: string) {
  if (!/^[a-f0-9]{64}$/i.test(signature)) return false;
  const bytes = Uint8Array.from(signature.match(/.{2}/g) || [], (value) => parseInt(value, 16));
  return crypto.subtle.verify("HMAC", await getSessionSigningKey(), bytes, new TextEncoder().encode(payload));
}
async function createSignedToken(claims: Record<string, unknown>) {
  const payload = pack(claims);
  return `${payload}.${await sign(payload)}`;
}
async function readSignedClaims(token: string, purpose: string) {
  if (token.length > 4096) return null;
  const parts = token.split(".");
  if (parts.length !== 2 || !(await verifySignature(parts[0], parts[1]))) return null;
  try {
    const bytes = Uint8Array.from(atob(parts[0]), (character) => character.charCodeAt(0));
    const claims = JSON.parse(new TextDecoder().decode(bytes));
    if (!isRecord(claims) || claims.purpose !== purpose || typeof claims.id !== "string" || typeof claims.sv !== "string" || typeof claims.exp !== "number" || claims.exp <= Date.now()) return null;
    return claims;
  } catch { return null; }
}
function publicSessionUser(row: any) {
  return { id: row.id, email: row.email, role: row.role, name: row.name, teamId: row.team_id };
}
async function issueSession(req: NextRequest, row: any, sessionVersion: string, mfaVerified = false, extra: Record<string, unknown> = {}) {
  const user = {
    ...publicSessionUser(row),
    sv: sessionVersion,
    exp: Date.now() + 86400000,
    ...(String(row.role).toUpperCase() === "ADMIN" ? { mfaVerified } : {}),
  };
  const token = await createSignedToken(user), response = out({ user, ...extra });
  response.cookies.set("phb_token", token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production" || new URL(req.url).protocol === "https:",
    sameSite: "lax",
    path: "/",
    maxAge: 86400,
  });
  return response;
}
async function session(req: NextRequest): Promise<SessionUser | null> {
  const raw =
    req.cookies.get("phb_token")?.value ||
    req.headers.get("authorization")?.replace(/^Bearer /i, "");
  try {
    await ensureMfaSchema();
    const [payload, sig] = (raw || "").split(".");
    if (!payload || !sig || !(await verifySignature(payload, sig))) return null;
    const bytes = Uint8Array.from(atob(payload), (c) => c.charCodeAt(0)),
      u = parseSessionUser(JSON.parse(new TextDecoder().decode(bytes)));
    if (!u || u.exp <= Date.now()) return null;
    const current = await db()
      .prepare("SELECT active,updated_at,role,mfa_enabled FROM users WHERE id=?")
      .bind(u.id)
      .first<{ active?: number; updated_at?: string; role?: string; mfa_enabled?: number }>();
    if (current?.active !== 1 || u.sv !== current.updated_at || String(u.role).toUpperCase() !== String(current.role).toUpperCase()) return null;
    if (String(current.role).toUpperCase() === "ADMIN" && (Number(current.mfa_enabled) !== 1 || u.mfaVerified !== true)) return null;
    return u;
  } catch {
    return null;
  }
}
function permit(u: SessionUser | null, roles: string[]) {
  return u && roles.includes(u.role);
}
const AUDIT_REDACTED_KEY = /password|secret|token|api.?key|authorization|cookie|session|email|phone|whatsapp|address|contact|name|message|body|note|photo|image|iban|bic|bank|reference|url|ip|reason/i;
function redactAuditDetails(value: unknown, key = ""): unknown {
  if (AUDIT_REDACTED_KEY.test(key)) return "[REDACTED]";
  if (Array.isArray(value)) return value.slice(0, 64).map((item) => redactAuditDetails(item));
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).slice(0, 64).map(([childKey, childValue]) => [
        childKey,
        redactAuditDetails(childValue, childKey),
      ]),
    );
  }
  if (typeof value === "string") return value.slice(0, 256);
  return value;
}
async function log(
  u: SessionUser | null,
  action: string,
  type: string,
  entity?: string,
  details?: unknown,
) {
  await db()
    .prepare("INSERT INTO audit_log VALUES (?,?,?,?,?,?,?,?)")
    .bind(
      uuid(),
      u?.id || null,
      u?.role || "System",
      action,
      type,
      entity || null,
      details ? JSON.stringify(redactAuditDetails(details)) : null,
      now(),
    )
    .run();
}
async function sendEmail(
  to: string | undefined,
  subject: string,
  html: string,
  context: { operation?: string; registrationId?: string } = {},
) {
  const key = runtimeEnv.RESEND_API_KEY,
    configuredFrom = runtimeEnv.RESEND_FROM?.trim(),
    configuredAddress = configuredFrom?.match(/<([^<>]+)>/)?.[1] || configuredFrom,
    // Keep production sends on the site's verified domain. Resend's shared
    // resend.dev test sender cannot deliver registrations to other clubs.
    from = configuredAddress?.toLowerCase().endsWith("@pcfbattle.be")
      ? configuredFrom
      : "PCF BATTLE <hello@pcfbattle.be>";
  const result = await deliverEmail({ apiKey: key, from, to, subject, html });
  const operation = context.operation || "transactional_email";
  if (!result.ok) {
    console.error(JSON.stringify({
      event: "email_delivery_failed",
      operation,
      ...(context.registrationId ? { registrationId: context.registrationId } : {}),
      reason: result.reason,
      ...(result.status ? { status: result.status } : {}),
      ...(result.providerCode ? { providerCode: result.providerCode } : {}),
      ...(result.errorName ? { errorName: result.errorName } : {}),
      ...(result.reason === "missing_configuration" ? {
        resendApiKeyConfigured: Boolean(key),
        resendFromConfigured: Boolean(from),
        recipientConfigured: Boolean(to),
      } : {}),
    }));
    return false;
  }
  if (context.registrationId) {
    console.info(JSON.stringify({
      event: "email_delivery_accepted",
      operation,
      registrationId: context.registrationId,
      ...(result.providerMessageId ? { providerMessageId: result.providerMessageId } : {}),
    }));
  }
  return true;
}
function emailOrigin() {
  const configured = runtimeEnv.SITE_ORIGIN?.trim();
  // Email links must never depend on the incoming request host. In production,
  // a missing optional override should use the app's canonical domain rather
  // than silently preventing every transactional email from being sent.
  const origin = new URL(configured || "https://www.pcfbattle.be");
  if (!/^https?:$/.test(origin.protocol) || origin.username || origin.password)
    throw new Error("SITE_ORIGIN must be an HTTP or HTTPS origin without credentials");
  if (process.env.NODE_ENV === "production" && origin.protocol !== "https:")
    throw new Error("SITE_ORIGIN must use HTTPS in production");
  return origin.origin;
}
function escapeEmailHtml(value: unknown) {
  return String(value ?? "").replace(
    /[&<>\"]/g,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '\"': "&quot;" })[
        character
      ] || character,
  );
}

function formatEmailDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(value + "T00:00:00Z");
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat("en-GB", {
        day: "numeric",
        month: "long",
        year: "numeric",
        timeZone: "UTC",
      }).format(date);
}
async function configuredFinanceDueDates() {
  await ensureFinanceSchema();
  const settings: any = await db()
    .prepare("SELECT deposit_due_date,final_due_date FROM finance_settings WHERE id='default'")
    .first();
  return {
    deposit: String(settings?.deposit_due_date || "2027-02-01"),
    balance: String(settings?.final_due_date || "2027-03-01"),
  };
}
function teamInviteEmail(
  origin: string,
  code: string,
  selectedClubName?: string,
  paymentDates?: { deposit?: string | null; balance?: string | null },
  tournamentInfo?: { venue_name?: string | null; venue_address?: string | null; hotel_name?: string | null; hotel_address?: string | null },
) {
  const safeOrigin = escapeEmailHtml(origin);
  const safeCode = escapeEmailHtml(code);
  const inviteUrl = `${origin}/signup?code=${encodeURIComponent(code)}`;
  const safeInviteUrl = escapeEmailHtml(inviteUrl);
  const selected = Boolean(selectedClubName);
  const safeClubName = escapeEmailHtml(selectedClubName);
  const safeVenueName = escapeEmailHtml(String(tournamentInfo?.venue_name || PCF_BATTLE_2027.venue.name).trim());
  const safeVenueAddress = escapeEmailHtml(String(tournamentInfo?.venue_address || PCF_BATTLE_2027.venue.address).trim());
  const safeHotelName = escapeEmailHtml(String(tournamentInfo?.hotel_name || PCF_BATTLE_2027.hotel.name).trim());
  const safeHotelAddress = escapeEmailHtml(String(tournamentInfo?.hotel_address || PCF_BATTLE_2027.hotel.address).trim());
  const selectedTeamsList = PCF_BATTLE_2027.selectedTeams.map((team) => "<li><strong>" + escapeEmailHtml(team.name) + "</strong> (" + escapeEmailHtml(team.country) + ")</li>").join("");
  const heading = selected ? "Your team has been selected" : "You have been invited";
  const preheader = selected
    ? "Your PCF BATTLE 2027 selection and team platform access code."
    : "Your invitation to join Powerchair Floorball Battle is ready.";
  const depositDueLabel = escapeEmailHtml(
    formatEmailDate(paymentDates?.deposit || "2027-02-01"),
  );
  const balanceDueLabel = escapeEmailHtml(
    formatEmailDate(paymentDates?.balance || PCF_BATTLE_2027.finalPaymentDeadline),
  );
  const delegationDueLabel = escapeEmailHtml(
    formatEmailDate(PCF_BATTLE_2027.finalDelegationDeadline),
  );
  const assistantDueLabel = escapeEmailHtml(
    formatEmailDate(PCF_BATTLE_2027.assistantDetailsDeadline),
  );
  const intro = selected
    ? `Dear <strong>${safeClubName}</strong>,<br><br>We are delighted to inform you that your team has been officially selected to participate in the <strong>Powerchair Floorball Battle 2027!</strong><br><br>We look forward to welcoming your delegation to Leuven, Belgium, for an exciting international tournament bringing together eight teams.`
    : "The organisation has invited you to create a team portal account. Use the invitation code below to complete your registration and choose your password.";
  const tournamentDetails = selected
    ? `<h3 style="margin:22px 0 10px;font-size:18px;line-height:1.35;color:#18181b">Tournament information</h3>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 18px;background:#fafafa;border:1px solid #e4e4e7;border-radius:12px">
        <tr><td style="padding:11px 14px;font-size:14px;font-weight:700;color:#52525b">Sports hall</td><td style="padding:11px 14px;font-size:14px;line-height:1.55;color:#27272a">${safeVenueName}, Leuven, Belgium</td></tr>
        <tr><td style="padding:11px 14px;font-size:14px;font-weight:700;color:#52525b">Sports hall address</td><td style="padding:11px 14px;font-size:14px;line-height:1.55;color:#27272a">${safeVenueAddress}</td></tr>
        <tr><td style="padding:11px 14px;font-size:14px;font-weight:700;color:#52525b">Hotel</td><td style="padding:11px 14px;font-size:14px;line-height:1.55;color:#27272a">${safeHotelName}</td></tr>
        <tr><td style="padding:11px 14px;font-size:14px;font-weight:700;color:#52525b">Hotel address</td><td style="padding:11px 14px;font-size:14px;line-height:1.55;color:#27272a">${safeHotelAddress}</td></tr>
        <tr><td style="padding:11px 14px;font-size:14px;font-weight:700;color:#52525b">Arrival</td><td style="padding:11px 14px;font-size:14px;line-height:1.55;color:#27272a">30 April 2027</td></tr>
        <tr><td style="padding:11px 14px;font-size:14px;font-weight:700;color:#52525b">Competition days</td><td style="padding:11px 14px;font-size:14px;line-height:1.55;color:#27272a">1 &amp; 2 May 2027</td></tr>
        <tr><td style="padding:11px 14px;font-size:14px;font-weight:700;color:#52525b">Departure</td><td style="padding:11px 14px;font-size:14px;line-height:1.55;color:#27272a">3 May 2027</td></tr>
      </table>
      <h3 style="margin:22px 0 10px;font-size:18px;line-height:1.35;color:#18181b">Participation fee &amp; payment deadlines</h3>
      <p style="margin:0 0 10px;font-size:14px;line-height:1.6;color:#52525b">The participation fee is <strong>€${PCF_BATTLE_2027.participationFee} per person</strong>.</p>
      <ul style="margin:0 0 18px;padding-left:22px;font-size:14px;line-height:1.7;color:#52525b">
        <li><strong>${depositDueLabel}:</strong> Pay the fixed €1,560 deposit.</li>
        <li><strong>${delegationDueLabel}:</strong> Submit your Final Delegation List.</li>
        <li><strong>${balanceDueLabel}:</strong> Pay the remaining balance based on your confirmed delegation size.</li>
        <li><strong>${assistantDueLabel}:</strong> Complete assistant details and final preparation, including rooms, tournament contact and individual needs.</li>
      </ul>
      <h3 style="margin:22px 0 10px;font-size:18px;line-height:1.35;color:#18181b">Delegation</h3>
      <ul style="margin:0 0 18px;padding-left:22px;font-size:14px;line-height:1.7;color:#52525b"><li>Each team may bring a delegation of up to ${PCF_BATTLE_2027.delegationLimit} people, including a maximum of ${PCF_BATTLE_2027.playerLimit} players.</li><li>All referees will be provided by the organisation in collaboration with IPCH.</li></ul>
      <h3 style="margin:22px 0 10px;font-size:18px;line-height:1.35;color:#18181b">Meals</h3>
      <ul style="margin:0 0 24px;padding-left:22px;font-size:14px;line-height:1.7;color:#52525b"><li>Breakfast is provided every morning during your stay.</li><li>Lunch is provided on both competition days, 1 and 2 May 2027.</li><li>Dinner is provided on 2 May 2027.</li><li>All other meals are the responsibility of your delegation.</li></ul>
      <h3 style="margin:22px 0 10px;font-size:18px;line-height:1.35;color:#18181b">Selected teams</h3>
      <ul style="margin:0 0 18px;padding-left:22px;font-size:14px;line-height:1.7;color:#52525b">${selectedTeamsList}</ul>`
    : "";
  const platformDetails = selected
    ? `<h3 style="margin:22px 0 10px;font-size:18px;line-height:1.35;color:#18181b">Your team platform</h3>
      <p style="margin:0 0 12px;font-size:14px;line-height:1.65;color:#52525b">To facilitate the preparations for the tournament, your team has been granted access to our online team platform. Through this platform, you will be able to manage your delegation and access important tournament information.</p>
      <p style="margin:0 0 22px;font-size:14px;line-height:1.65;color:#52525b">Please use the personal team access code below to set up your team account and sign in to the platform. </p>`
    : "";
  const emailClosing = selected
    ? `<p style="margin:0 0 16px;font-size:14px;line-height:1.65;color:#52525b">If you have any questions regarding your participation or the tournament, please do not hesitate to contact us at <a href="mailto:hello@pcfbattle.be" style="color:#db2777">hello@pcfbattle.be</a>.</p>
      <p style="margin:0;font-size:14px;line-height:1.65;color:#52525b">Kind regards,</p>`
    : `<p style="margin:0;font-size:14px;line-height:1.6;color:#71717a">Need help? Contact the organisation at <a href="mailto:hello@pcfbattle.be" style="color:#db2777">hello@pcfbattle.be</a>.</p>`;
  const logoUrl = `${safeOrigin}/PFB_Logo_Pink.svg`;

  return `<!doctype html>
<html lang="en">
  <body style="margin:0;background:#f5f5f7;color:#18181b;font-family:Arial,Helvetica,sans-serif">
    <div style="display:none;max-height:0;overflow:hidden;opacity:0">${preheader}</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f5f5f7">
      <tr>
        <td align="center" style="padding:32px 14px">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:680px;background:#ffffff;border:1px solid #e4e4e7;border-radius:18px;overflow:hidden">
            <tr>
              <td align="center" style="padding:32px 32px 24px;border-top:6px solid #ec4899">
                <img src="${escapeEmailHtml(logoUrl)}" width="82" alt="PCF BATTLE" style="display:block;width:82px;height:auto;margin:0 auto 18px">
                <div style="font-size:13px;font-weight:700;letter-spacing:1.8px;color:#ec4899">PCF BATTLE</div>
                <h1 style="margin:8px 0 0;font-size:28px;line-height:1.2;color:#18181b">Powerchair Floorball Battle</h1>
              </td>
            </tr>
            <tr>
              <td style="padding:34px 40px 38px">
                <h2 style="margin:0 0 14px;font-size:22px;line-height:1.3;color:#18181b">${heading}</h2>
                <p style="margin:0 0 22px;font-size:16px;line-height:1.65;color:#52525b">${intro}</p>
                ${tournamentDetails}
                ${platformDetails}
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 24px;background:#fdf2f8;border:1px solid #fbcfe8;border-radius:12px">
                  <tr>
                    <td align="center" style="padding:20px">
                      <div style="margin-bottom:7px;font-size:12px;font-weight:700;letter-spacing:1.5px;color:#9d174d">${selected ? "TEAM ACCESS CODE" : "INVITATION CODE"}</div>
                      <div style="font-size:28px;font-weight:800;letter-spacing:3px;color:#18181b">${safeCode}</div>
                    </td>
                  </tr>
                </table>
                <table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 auto 26px">
                  <tr>
                    <td align="center" bgcolor="#ec4899" style="border-radius:10px">
                      <a href="${safeInviteUrl}" style="display:inline-block;padding:14px 24px;color:#ffffff;font-size:16px;font-weight:700;text-decoration:none">${selected ? "Access the team platform" : "Complete team registration"}</a>
                    </td>
                  </tr>
                </table>
                <p style="margin:0 0 10px;font-size:14px;line-height:1.6;color:#71717a">If the button does not work, visit:</p>
                <p style="margin:0 0 24px;font-size:14px;line-height:1.6;word-break:break-all"><a href="${safeInviteUrl}" style="color:#db2777">${safeInviteUrl}</a></p>
                ${emailClosing}
              </td>
            </tr>
            <tr>
              <td style="padding:0;background:#fafafa;border-top:1px solid #e4e4e7">
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                  <tr>
                    <td width="31%" align="center" valign="middle" style="padding:26px 22px">
                      <img src="${escapeEmailHtml(logoUrl)}" width="112" alt="Powerchair Floorball Battle Belgium" style="display:block;width:100%;max-width:112px;height:auto;margin:0 auto">
                    </td>
                    <td width="2" style="width:2px;background:#ec1970;font-size:0;line-height:0">&nbsp;</td>
                    <td valign="middle" style="padding:26px 24px 26px 28px">
                      <div style="font-size:21px;font-weight:800;line-height:1.25;color:#18181b">Senne Brouwers &amp;<br>Seppe Hemerijckx</div>
                      <div style="margin-top:8px;font-size:13px;font-weight:800;letter-spacing:1.2px;color:#ec4899">ORGANIZERS</div>
                      <div style="margin-top:18px;font-size:15px;font-weight:800;line-height:1.35;letter-spacing:.4px;color:#27272a">POWERCHAIR FLOORBALL BATTLE</div>
                      <div style="margin-top:10px;font-size:14px;font-weight:700"><a href="mailto:hello@pcfbattle.be" style="color:#db2777;text-decoration:none">hello@pcfbattle.be</a></div>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
}
function registrationEmail(origin: string, clubName: string, waitingList = false) {
  const title = waitingList ? "Your team was not selected" : "Registration received";
  const intro = waitingList
    ? `Thank you for applying with <strong>${escapeEmailHtml(clubName)}</strong>. Unfortunately, your team was not selected for the tournament at this time.`
    : `We have received the registration for <strong>${escapeEmailHtml(clubName)}</strong>.`;
  const next = waitingList
    ? "If you would like your team to be considered for the waiting list, simply reply to this email and let us know. We will contact you if a place becomes available."
    : "After the registration deadline on 1 December 2026, we will review all registrations and select the teams that will participate. Sending this registration does not yet guarantee a place in the tournament."; 
  const logoUrl = `${escapeEmailHtml(origin)}/PFB_Logo_Pink.svg`;
  return `<!doctype html><html lang="en"><body style="margin:0;background:#f5f5f7;color:#18181b;font-family:Arial,Helvetica,sans-serif"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f5f5f7"><tr><td align="center" style="padding:32px 14px"><table role="presentation" width="100%" style="max-width:680px;background:#fff;border:1px solid #e4e4e7;border-radius:18px;overflow:hidden"><tr><td align="center" style="padding:32px 32px 24px;border-top:6px solid #ec4899"><img src="${logoUrl}" width="82" alt="PCF BATTLE" style="display:block;width:82px;height:auto;margin:0 auto 18px"><div style="font-size:13px;font-weight:700;letter-spacing:1.8px;color:#ec4899">PCF BATTLE</div><h1 style="margin:8px 0 0;font-size:28px;line-height:1.2;color:#18181b">Powerchair Floorball Battle</h1></td></tr><tr><td style="padding:34px 40px 38px"><h2 style="margin:0 0 14px;font-size:22px;line-height:1.3;color:#18181b">${title}</h2><div style="font-size:16px;line-height:1.65;color:#52525b"><p>${intro}</p><p>${next}</p><p style="margin-bottom:0">Questions? Contact <a href="mailto:hello@pcfbattle.be" style="color:#db2777">hello@pcfbattle.be</a>.</p></div></td></tr><tr><td style="padding:0;background:#fafafa;border-top:1px solid #e4e4e7"><table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td width="31%" align="center" valign="middle" style="padding:26px 22px"><img src="${logoUrl}" width="112" alt="Powerchair Floorball Battle Belgium" style="display:block;width:100%;max-width:112px;height:auto;margin:0 auto"></td><td width="2" style="width:2px;background:#ec1970;font-size:0;line-height:0">&nbsp;</td><td valign="middle" style="padding:26px 24px 26px 28px"><div style="font-size:21px;font-weight:800;line-height:1.25;color:#18181b">Senne Brouwers &amp;<br>Seppe Hemerijckx</div><div style="margin-top:8px;font-size:13px;font-weight:800;letter-spacing:1.2px;color:#ec4899">ORGANIZERS</div><div style="margin-top:18px;font-size:15px;font-weight:800;line-height:1.35;letter-spacing:.4px;color:#27272a">POWERCHAIR FLOORBALL BATTLE</div><div style="margin-top:10px;font-size:14px;font-weight:700"><a href="mailto:hello@pcfbattle.be" style="color:#db2777;text-decoration:none">hello@pcfbattle.be</a></div></td></tr></table></td></tr></table></td></tr></table></body></html>`;
}
async function sendAppEmail(
  req: NextRequest,
  to: string | undefined,
  subject: string,
  template: (origin: string) => string,
  context: { operation?: string; registrationId?: string } = {},
) {
  try {
    return await sendEmail(to, subject, template(emailOrigin()), context);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const reason = message === "SITE_ORIGIN is required in production"
      ? "missing_site_origin"
      : message.startsWith("SITE_ORIGIN must") || (Boolean(runtimeEnv.SITE_ORIGIN?.trim()) && error instanceof TypeError)
        ? "invalid_site_origin"
        : "email_template_error";
    const errorName = error instanceof Error && /^[a-z0-9_-]{1,64}$/i.test(error.name)
      ? error.name
      : "UnknownError";
    console.error(JSON.stringify({
      event: "email_template_error",
      operation: context.operation || "transactional_email",
      ...(context.registrationId ? { registrationId: context.registrationId } : {}),
      reason,
      errorName,
      siteOriginConfigured: Boolean(runtimeEnv.SITE_ORIGIN?.trim()),
    }));
    return false;
  }
}
async function syncAccommodation(teamId: string) {
  if (!teamId) return;
  await ensureScheduleSchema();
  const settings: any = await db().prepare("SELECT fixed_tournament_costs,single_room_supplement FROM tournaments WHERE active=1 LIMIT 1").first();
  const assignments = (await db()
    .prepare("SELECT ra.room_id FROM room_assignments ra JOIN delegation_members m ON m.id=ra.member_id WHERE m.team_id=? AND COALESCE(m.role,'')!='REFEREE' AND COALESCE(m.member_type,'')!='REFEREE'")
    .bind(teamId)
    .all()).results as any[];
  const baseCost = Number(settings?.fixed_tournament_costs || 0);
  const singleSupplement = Number(settings?.single_room_supplement || 0);
  const occupantsByRoom = new Map<string, number>();
  for (const assignment of assignments) occupantsByRoom.set(assignment.room_id, (occupantsByRoom.get(assignment.room_id) || 0) + 1);
  const singleRooms = [...occupantsByRoom.values()].filter((occupants) => occupants === 1).length;
  const amount = assignments.length * baseCost + singleRooms * singleSupplement,
    ts = now();
  await db()
    .prepare(
      "INSERT INTO payments (id,team_id,amount,description,status,due_date,last_reminder_at,notes,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET amount=excluded.amount,updated_at=excluded.updated_at",
    )
    .bind(
      `accommodation-${teamId}`,
      teamId,
      amount,
      "Accommodation",
      "pending",
      null,
      null,
      "Automatically calculated per assigned person",
      ts,
      ts,
    )
    .run();
}
async function syncRoomFinancialAdjustment(teamId: string) {
  if (!teamId || !(await teamHasPaidDeposit(teamId))) return null;
  await ensureFinanceSchema();
  const deposit: any = await db()
    .prepare("SELECT * FROM invoices WHERE team_id=? AND invoice_type='DEPOSIT' AND status!='cancelled' ORDER BY issued_at DESC LIMIT 1")
    .bind(teamId)
    .first();
  if (!deposit) return null;
  // Legacy deposit invoices may have been generated as a percentage of the
  // expected roster. Preserve those records and surface them for review rather
  // than creating a silent adjustment against the new fixed deposit model.
  if (roundMoney(Number(deposit.total_amount || 0)) !== 1560) return null;
  const [depositPayments, existingAdjustments, settings, review] = await Promise.all([
    db().prepare("SELECT COALESCE(SUM(amount),0) AS paid FROM finance_payments WHERE invoice_id=?").bind(deposit.id).first<any>(),
    db().prepare("SELECT * FROM invoices WHERE team_id=? AND invoice_type IN ('ROOM_ADJUSTMENT','ROOM_CREDIT') AND status!='cancelled' ORDER BY issued_at,id").bind(teamId).all(),
    db().prepare("SELECT final_due_days,final_due_date FROM finance_settings WHERE id='default'").first<any>(),
    buildTeamReview(teamId, false),
  ]);
  if (Number(depositPayments?.paid || 0) < Number(deposit.total_amount || 0) || !review) return null;
  const existing = (existingAdjustments.results || []) as any[];
  let originalTotal = 0;
  let depositSnapshot: any = {};
  try {
    depositSnapshot = JSON.parse(String(deposit.snapshot || "{}"));
    originalTotal = Number(depositSnapshot.approved_snapshot?.pricing?.total || 0);
  } catch { originalTotal = 0; }
  if (!(originalTotal > 0)) {
    // A fixed €1,560 deposit is not evidence that the original participation
    // total was €5,200. Without a recorded baseline, an automatic room
    // adjustment could create a large and incorrect credit or charge.
    if (!depositSnapshot.room_adjustment_review_required) {
      depositSnapshot.room_adjustment_review_required = true;
      depositSnapshot.room_adjustment_review_reason = "No historical participation-price baseline is available.";
      await db().prepare("UPDATE invoices SET snapshot=?,updated_at=? WHERE id=?").bind(JSON.stringify(depositSnapshot), now(), deposit.id).run();
      await log(null, "ROOM_ADJUSTMENT_REQUIRES_ADMIN_REVIEW", "invoice", deposit.id, { team_id: teamId, reason: "missing_historical_baseline" });
    }
    return null;
  }
  const revisedTotal = roundMoney(Number(review.pricing.total || 0));
  const targetAdjustment = roundMoney(revisedTotal - originalTotal);
  const currentAdjustment = roundMoney(existing.reduce((sum, invoice) => sum + Number(invoice.total_amount || 0), 0));
  const delta = roundMoney(targetAdjustment - currentAdjustment);
  if (Math.abs(delta) < 0.01) return null;

  const latest = existing[existing.length - 1];
  let latestPaid = 0;
  if (latest) {
    const paid: any = await db().prepare("SELECT COALESCE(SUM(amount),0) AS paid FROM finance_payments WHERE invoice_id=?").bind(latest.id).first();
    latestPaid = Number(paid?.paid || 0);
  }
  const canVoidLatest = Boolean(latest && latestPaid === 0 && latest.status !== "paid");
  const otherAdjustment = canVoidLatest
    ? roundMoney(existing.filter((invoice) => invoice.id !== latest.id).reduce((sum, invoice) => sum + Number(invoice.total_amount || 0), 0))
    : currentAdjustment;
  const amount = roundMoney(targetAdjustment - otherAdjustment);
  const invoiceType = amount >= 0 ? "ROOM_ADJUSTMENT" : "ROOM_CREDIT";
  const timestamp = now();
  const dueAt = amount < 0 ? null : new Date(Date.now() + Number(settings?.final_due_days || 30) * 86400000).toISOString().slice(0, 10);
  const snapshot = JSON.stringify({
    kind: invoiceType === "ROOM_CREDIT" ? "credit_note" : "additional_invoice",
    reason: "Room allocation changed after the deposit was paid",
    original_total: originalTotal,
    revised_total: revisedTotal,
    room_adjustment: amount,
    single_room_count: Number(review.pricing.singleRoomCount || 0),
    single_room_supplement: Number(review.pricing.singleSupplement || 0),
  });
  if (canVoidLatest) {
    await db().prepare("UPDATE invoices SET status='cancelled',updated_at=? WHERE id=?").bind(timestamp, latest.id).run();
    if (Math.abs(amount) < 0.01)
      return { id: latest.id, invoice_type: latest.invoice_type, amount: 0, cancelled: true };
  } else if (Math.abs(amount) < 0.01) {
    return null;
  }
  const number: any = await db().prepare("SELECT COUNT(*) AS count FROM invoices WHERE team_id=? AND invoice_type IN ('ROOM_ADJUSTMENT','ROOM_CREDIT')").bind(teamId).first();
  const sequence = String(Number(number?.count || 0) + 1).padStart(2, "0");
  const id = uuid();
  const invoiceNumber = `${deposit.invoice_number}-ROOM-${sequence}`;
  await db().prepare("INSERT INTO invoices (id,team_id,invoice_number,invoice_type,participant_count,unit_price,subtotal,deposit_percentage,total_amount,issued_at,due_at,status,snapshot,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .bind(id, teamId, invoiceNumber, invoiceType, Number(review.members?.length || 0), Number(review.pricing.unitPrice || 0), amount, 0, amount, timestamp, dueAt, "issued", snapshot, timestamp, timestamp).run();
  return { id, invoice_type: invoiceType, invoice_number: invoiceNumber, amount };
}
async function syncRoomFinancials(teamId: string, actor: SessionUser) {
  await syncAccommodation(teamId);
  if (!(await teamHasPaidDeposit(teamId))) return;
  const adjustment = await syncRoomFinancialAdjustment(teamId);
  if (adjustment) await log(actor, adjustment.cancelled ? "VOID_ROOM_FINANCIAL_ADJUSTMENT" : adjustment.invoice_type === "ROOM_CREDIT" ? "ISSUE_ROOM_CREDIT" : "ISSUE_ROOM_ADJUSTMENT", "invoice", adjustment.id, { team_id: teamId, amount: adjustment.amount, cancelled: Boolean(adjustment.cancelled) });
}
async function syncConfirmedBalanceInvoice(teamId: string, actor: SessionUser | null) {
  await ensureFinanceSchema();
  await ensureTeamPreparationSchema();
  const [team, members, players, deposit, balance] = await Promise.all([
    db().prepare("SELECT name,delegation_status FROM teams WHERE id=?").bind(teamId).first<any>(),
    db().prepare("SELECT COUNT(*) count FROM delegation_members WHERE team_id=? AND COALESCE(role,'')!='REFEREE' AND COALESCE(member_type,'')!='REFEREE'").bind(teamId).first<any>(),
    db().prepare("SELECT COUNT(*) count FROM delegation_members WHERE team_id=? AND (member_type='PLAYER' OR role='PLAYER')").bind(teamId).first<any>(),
    db().prepare("SELECT id,invoice_number,total_amount,snapshot FROM invoices WHERE team_id=? AND invoice_type='DEPOSIT' AND status!='cancelled' ORDER BY issued_at DESC LIMIT 1").bind(teamId).first<any>(),
    db().prepare("SELECT * FROM invoices WHERE team_id=? AND invoice_type='BALANCE' AND status!='cancelled' ORDER BY issued_at DESC LIMIT 1").bind(teamId).first<any>(),
  ]);
  const depositPaidRow = deposit ? await db().prepare("SELECT COALESCE(SUM(amount),0) paid FROM finance_payments WHERE invoice_id=?").bind(deposit.id).first<any>() : null;
  const total = roundMoney(Number(members?.count || 0) * PARTICIPATION_FEE), depositPaid = roundMoney(Number(depositPaidRow?.paid || 0)), amount = roundMoney(Math.max(0, total - depositPaid)), timestamp = now();
  if (team?.delegation_status === "Confirmed") await db().prepare("UPDATE teams SET confirmed_delegation_size=?,confirmed_player_count=?,updated_at=? WHERE id=?").bind(Number(members?.count || 0), Number(players?.count || 0), timestamp, teamId).run();
  if (!deposit || (team?.delegation_status !== "Confirmed" && !balance)) return { total, depositPaid, balance: amount, overpayment: Math.max(0, depositPaid - total) };
  if (balance) {
    const paidRow: any = await db().prepare("SELECT COALESCE(SUM(amount),0) paid FROM finance_payments WHERE invoice_id=?").bind(balance.id).first();
    const paid = roundMoney(Number(paidRow?.paid || 0));
    const status = paid > 0 && paid >= amount ? "paid" : paid > 0 ? "partially_paid" : "issued";
    await db().prepare("UPDATE invoices SET participant_count=?,unit_price=?,subtotal=?,total_amount=?,status=?,due_at=?,updated_at=? WHERE id=?").bind(Number(members?.count || 0), PARTICIPATION_FEE, amount, amount, status, FINAL_PAYMENT_DEADLINE, timestamp, balance.id).run();
    if (paid > amount) await log(actor, "PAYMENT_DISCREPANCY_REVIEW", "invoice", balance.id, { team_id: teamId, paid, revised_balance: amount, overpayment: roundMoney(paid - amount) });
  } else if (depositPaid > 0 && amount > 0) {
    const priorBalances: any = await db().prepare("SELECT COUNT(*) count FROM invoices WHERE team_id=? AND invoice_type='BALANCE'").bind(teamId).first();
    const suffix = Number(priorBalances?.count || 0) ? `-BAL-${String(Number(priorBalances.count) + 1).padStart(2, "0")}` : "-BAL";
    const invoiceId = uuid(), invoiceNumber = `${deposit.invoice_number}${suffix}`, snapshot = JSON.stringify({ team_name: team?.name || "Team", delegation_size: Number(members?.count || 0), unit_price: PARTICIPATION_FEE, total_participation_fee: total, confirmed_deposit_payment: depositPaid, remaining_balance: amount });
    await db().prepare("INSERT INTO invoices (id,team_id,invoice_number,invoice_type,participant_count,unit_price,subtotal,deposit_percentage,total_amount,issued_at,due_at,status,snapshot,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(invoiceId, teamId, invoiceNumber, "BALANCE", Number(members?.count || 0), PARTICIPATION_FEE, amount, 0, amount, timestamp, FINAL_PAYMENT_DEADLINE, "issued", snapshot, timestamp, timestamp).run();
  }
  await log(actor, "RECALCULATE_CONFIRMED_BALANCE", "team", teamId, { delegation_size: Number(members?.count || 0), total, confirmed_deposit_payment: depositPaid, remaining_balance: amount });
  return { total, depositPaid, balance: amount, overpayment: Math.max(0, depositPaid - total) };
}
async function list(table: string, where = "", values: any[] = [], columns = "*") {
  const r = await db()
    .prepare(`SELECT ${columns} FROM ${table} ${where}`)
    .bind(...values)
    .all();
  return r.results.map((x: any) => {
    for (const k of ["team_ids", "referee_ids", "data"])
      if (typeof x[k] === "string")
        try {
          x[k] = JSON.parse(x[k]);
        } catch {}
    delete x.password;
    return x;
  });
}
async function seed(force = false, preserveAdminId?: string) {
  if (force)
    for (const t of [
      "audit_log",
      "match_events",
      "goal_events",
      "preregistrations",
      "room_assignments",
      "brackets",
      "payments",
      "invites",
      "links",
      "rooms",
      "matches",
      "groups",
      "delegation_members",
      "teams",
      "tournaments",
    ])
      await db().prepare(`DELETE FROM ${t}`).run();
  if (force && preserveAdminId)
    await db().prepare("UPDATE users SET active=1 WHERE id=? AND role='ADMIN'").bind(preserveAdminId).run();
  if ((await db().prepare("SELECT COUNT(*) c FROM teams").first<any>())?.c)
    return { seeded: false };
  const ts = now(),
    names = [
      "Brussels Falcons",
      "Antwerp Dragons",
      "Leuven Knights",
      "Ghent Wolves",
      "Rotterdam Phoenix",
      "Liège Lions",
      "Eindhoven Titans",
      "Cologne Bears",
    ],
    colors = [
      "#ec4899",
      "#f97316",
      "#8b5cf6",
      "#0ea5e9",
      "#ef4444",
      "#eab308",
      "#10b981",
      "#64748b",
    ];
  const q: any[] = [
    db()
      .prepare(
        "INSERT OR IGNORE INTO tournaments (id,name,start_date,end_date,city,country,active,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)",
      )
      .bind(
        "tournament-1",
        "PCF Battle 2027",
        "2027-05-01",
        "2027-05-02",
        "Leuven",
        "Belgium",
        1,
        ts,
        ts,
      ),
    db()
      .prepare(
        "INSERT OR IGNORE INTO users (id,email,password,role,name,team_id,country,photo,active,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
      )
      .bind(
        "admin-1",
        "admin@phb.app",
        await hashPassword(crypto.randomUUID()),
        "ADMIN",
        "Tournament Admin",
        null,
        "Belgium",
        null,
        1,
        ts,
        ts,
      ),
    db()
      .prepare(
        "INSERT OR IGNORE INTO users (id,email,password,role,name,team_id,country,photo,active,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
      )
      .bind(
        "ref-1",
        "ref@phb.app",
        await hashPassword(crypto.randomUUID()),
        "REFEREE",
        "Marc Janssen",
        null,
        "Belgium",
        null,
        1,
        ts,
        ts,
      ),
    db()
      .prepare(
        "INSERT OR IGNORE INTO users (id,email,password,role,name,team_id,country,photo,active,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
      )
      .bind(
        "ref-2",
        "ref2@phb.app",
        await hashPassword(crypto.randomUUID()),
        "REFEREE",
        "Anna Rossi",
        null,
        "Italy",
        null,
        1,
        ts,
        ts,
      ),
  ];
  for (let i = 0; i < 8; i++) {
    q.push(
      db()
        .prepare(
          "INSERT INTO teams (id,name,contact_person,color,logo,team_photo,phone,address,website,group_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
        )
        .bind(
          `team-${i + 1}`,
          names[i],
          `${names[i]} contact`,
          colors[i],
          null,
          null,
          null,
          null,
          null,
          i < 4 ? "A" : "B",
          ts,
          ts,
        ),
    );
    q.push(
      db()
        .prepare(
          "INSERT OR IGNORE INTO users (id,email,password,role,name,team_id,country,photo,active,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
        )
        .bind(
          `team-user-${i + 1}`,
          `team${i || ""}@phb.app`,
          await hashPassword(crypto.randomUUID()),
          "TEAM",
          names[i],
          `team-${i + 1}`,
          null,
          null,
          1,
          ts,
          ts,
        ),
    );
    q.push(
      db()
        .prepare(
          "INSERT INTO rooms (id,number,capacity,price,locked,team_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)",
        )
        .bind(
          `room-${i + 1}`,
          String(201 + i),
          2,
          80,
          0,
          `team-${i + 1}`,
          ts,
          ts,
        ),
    );
  }
  await db().batch(q);
  await db().batch([
    db()
      .prepare("INSERT INTO groups VALUES (?,?,?,?,?,?)")
      .bind(
        "group-a",
        "tournament-1",
        "A",
        JSON.stringify(["team-1", "team-2", "team-3", "team-4"]),
        ts,
        ts,
      ),
    db()
      .prepare("INSERT INTO groups VALUES (?,?,?,?,?,?)")
      .bind(
        "group-b",
        "tournament-1",
        "B",
        JSON.stringify(["team-5", "team-6", "team-7", "team-8"]),
        ts,
        ts,
      ),
  ]);
  const games = [
    [1, 2, 4, 3, "live", "14:30", "A"],
    [5, 6, 6, 2, "finished", "12:00", "B"],
    [3, 4, 3, 3, "finished", "13:15", "A"],
    [7, 8, 0, 0, "scheduled", "16:00", "B"],
    [1, 3, 0, 0, "scheduled", "17:15", "A"],
    [2, 4, 2, 1, "finished", "10:00", "A"],
    [5, 7, 5, 2, "finished", "10:45", "B"],
    [6, 8, 4, 4, "finished", "11:30", "B"],
    [1, 4, 6, 1, "finished", "09:00", "A"],
    [5, 8, 3, 0, "finished", "09:45", "B"],
  ] as any[][];
  await db().batch(
    games.map((g, i) =>
      db()
        .prepare("INSERT INTO matches (id,tournament_id,home_team_id,away_team_id,home_score,away_score,status,court,start_time,referee_ids,group_id,period,clock,version,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .bind(
          `match-${i + 1}`,
          "tournament-1",
          `team-${g[0]}`,
          `team-${g[1]}`,
          g[2],
          g[3],
          g[4],
          "Court 1",
          g[5],
          JSON.stringify(["ref-1", "ref-2"]),
          g[6],
          "1st half",
          "20:00",
          1,
          ts,
          ts,
        ),
    ),
  );
  await db().batch(
    names.flatMap((name, i) =>
      [0, 1, 2, 3, 4, 5, 6, 7].map((n, j) =>
        db()
          .prepare(
            "INSERT INTO delegation_members (id,team_id,name,role,dob,dietary,notes,number,photo,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
          )
          .bind(
            `member-${i + 1}-${j + 1}`,
            `team-${i + 1}`,
            j < 6
              ? `${name.split(" ")[0]} Player ${j + 1}`
              : j === 6
                ? "Head Coach"
                : "Team Assistant",
            j < 6 ? "PLAYER" : j === 6 ? "COACH" : "ASSISTANT",
            null,
            j === 2 ? "Vegetarian" : null,
            null,
            j < 6 ? n + 2 : null,
            null,
            ts,
            ts,
          ),
      ),
    ),
  );
  await db().batch(
    names.map((name, i) =>
      db()
        .prepare("INSERT INTO payments (id,team_id,amount,description,status,due_date,last_reminder_at,notes,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
        .bind(
          `payment-${i + 1}`,
          `team-${i + 1}`,
          800,
          "Tournament registration",
          i < 5 ? "paid" : i === 7 ? "overdue" : "pending",
          "2027-03-31",
          null,
          null,
          ts,
          ts,
        ),
    ),
  );
  await db()
    .prepare(
      "INSERT INTO links (id,title,url,target_url,description,category,sort_order,active,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
    )
    .bind(
      "link-1",
      "Powerchair floorball rules",
      "https://www.powerchairhockey.org/",
      null,
      "Official rules and resources",
      "Rules",
      0,
      1,
      ts,
      ts,
    )
    .run();
  await db().batch(
    ["G10", "Park Inn by Radisson", "Leuven", "Sport Vlaanderen"]
      .map((n, i) =>
        db()
          .prepare(
            "INSERT INTO links (id,title,url,target_url,description,category,sort_order,active,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
          )
          .bind(
            `sponsor-${i + 1}`,
            n,
            [
              "/sponsor-g10.png",
              "/sponsor-parkinn.png",
              "/sponsor-leuven.png",
              "/sponsor-sportvlaanderen.png",
            ][i],
            null,
            "Sponsor logo",
            "Sponsor",
            i,
            1,
            ts,
            ts,
          ),
      )
      .filter(Boolean),
  );
  await log(null, "SEED", "system", "tournament-1");
  return { seeded: true };
}
async function standings() {
  const teams: any[] = (await list("teams")) as any[],
    matches: any[] = (await list(
      "matches",
      "WHERE status='finished' AND confirmed=1",
    )) as any[];
  return teams
    .map((t) => {
      let p = 0,
        w = 0,
        d = 0,
        l = 0,
        gf = 0,
        ga = 0;
      for (const m of matches)
        if ([m.home_team_id, m.away_team_id].includes(t.id)) {
          p++;
          const home = m.home_team_id === t.id,
            a = home ? m.home_score : m.away_score,
            b = home ? m.away_score : m.home_score;
          gf += a;
          ga += b;
          a > b ? w++ : a === b ? d++ : l++;
        }
      return {
        ...t,
        played: p,
        won: w,
        drawn: d,
        lost: l,
        goalsFor: gf,
        goalsAgainst: ga,
        goalDifference: gf - ga,
        points: w * 3 + d,
      };
    })
    .sort(
      (a, b) =>
        b.points - a.points ||
        b.goalDifference - a.goalDifference ||
        b.goalsFor - a.goalsFor,
    );
}
function parseJson<T>(value: unknown, fallback: T): T {
  if (Array.isArray(value) || (value && typeof value === "object")) return value as T;
  try { return JSON.parse(String(value || "")) as T; } catch { return fallback; }
}
function timeToMinutes(value: string) {
  const [hours, minutes] = String(value || "00:00").split(":").map(Number);
  return (hours || 0) * 60 + (minutes || 0);
}
function makeRoundRobin(ids: string[]) {
  const teams = [...new Set(ids.filter(Boolean))];
  if (teams.length % 2) teams.push("");
  const rounds: { home: string; away: string }[][] = [];
  for (let round = 0; round < teams.length - 1; round++) {
    const games: { home: string; away: string }[] = [];
    for (let i = 0; i < teams.length / 2; i++) {
      const home = teams[i], away = teams[teams.length - 1 - i];
      if (home && away) games.push({ home, away });
    }
    rounds.push(games);
    teams.splice(1, 0, teams.pop() as string);
  }
  return rounds;
}
async function groupStandingsFor(tournamentId: string, groupId: string) {
  const teams: any[] = (await list("teams", "WHERE upper(replace(group_id,'group-',''))=? ORDER BY name", [groupId])) as any[];
  const matches: any[] = (await list("matches", "WHERE tournament_id=? AND upper(replace(group_id,'group-',''))=? AND status='finished' AND confirmed=1", [tournamentId, groupId])) as any[];
  return teams.map((team) => {
    let played = 0, points = 0, gf = 0, ga = 0;
    for (const match of matches) if ([match.home_team_id, match.away_team_id].includes(team.id)) {
      played++;
      const home = match.home_team_id === team.id, scored = home ? Number(match.home_score) : Number(match.away_score), conceded = home ? Number(match.away_score) : Number(match.home_score);
      gf += scored; ga += conceded; points += scored > conceded ? 3 : scored === conceded ? 1 : 0;
    }
    return { ...team, played, points, goalsFor: gf, goalsAgainst: ga, goalDifference: gf - ga };
  }).sort((a, b) => b.points - a.points || b.goalDifference - a.goalDifference || b.goalsFor - a.goalsFor || a.name.localeCompare(b.name));
}
async function resolveBracketProgression(tournamentId: string) {
  const bracket: any = await db().prepare("SELECT id,data FROM brackets WHERE active=1 ORDER BY created_at DESC LIMIT 1").first();
  if (!bracket) return;
  const data: any = parseJson(bracket.data, {});
  const standings = { A: await groupStandingsFor(tournamentId, "A"), B: await groupStandingsFor(tournamentId, "B") };
  const games = [...(data.consolation || []), ...(data.championship || []), ...(data.finals || [])];
  const matches: any[] = (await db().prepare("SELECT * FROM matches WHERE tournament_id=? AND group_id LIKE 'KO:%'").bind(tournamentId).all()).results as any[];
  const matchByKey: Record<string, any> = Object.fromEntries(matches.map((match) => [match.group_id, match]));
  const sources: Record<string, [any, any]> = {
    "KO:5a": [{ type: "GROUP_POSITION", group: "A", position: 3 }, { type: "GROUP_POSITION", group: "B", position: 4 }],
    "KO:5b": [{ type: "GROUP_POSITION", group: "B", position: 3 }, { type: "GROUP_POSITION", group: "A", position: 4 }],
    "KO:sf1": [{ type: "GROUP_POSITION", group: "A", position: 1 }, { type: "GROUP_POSITION", group: "B", position: 2 }],
    "KO:sf2": [{ type: "GROUP_POSITION", group: "B", position: 1 }, { type: "GROUP_POSITION", group: "A", position: 2 }],
    "KO:7th": [{ type: "MATCH_LOSER", match: "KO:5a" }, { type: "MATCH_LOSER", match: "KO:5b" }],
    "KO:5th": [{ type: "MATCH_WINNER", match: "KO:5a" }, { type: "MATCH_WINNER", match: "KO:5b" }],
    "KO:3rd": [{ type: "MATCH_LOSER", match: "KO:sf1" }, { type: "MATCH_LOSER", match: "KO:sf2" }],
    "KO:final": [{ type: "MATCH_WINNER", match: "KO:sf1" }, { type: "MATCH_WINNER", match: "KO:sf2" }],
  };
  const resolve = (source: any): string | null => {
    if (source.type === "GROUP_POSITION") return standings[source.group as "A" | "B"][source.position - 1]?.id || null;
    const sourceMatch = matchByKey[source.match];
    if (!sourceMatch || sourceMatch.status !== "finished" || !sourceMatch.confirmed || sourceMatch.home_team_id?.startsWith("source:") || sourceMatch.away_team_id?.startsWith("source:")) return null;
    const winner = Number(sourceMatch.home_score) >= Number(sourceMatch.away_score) ? sourceMatch.home_team_id : sourceMatch.away_team_id;
    return source.type === "MATCH_LOSER" ? (winner === sourceMatch.home_team_id ? sourceMatch.away_team_id : sourceMatch.home_team_id) : winner;
  };
  const resolvedTeamIds = [...new Set(matches.flatMap((match: any) => [match.home_team_id, match.away_team_id]).filter((id: unknown): id is string => typeof id === "string" && !id.startsWith("source:") && !id.startsWith("dependency:")))] as string[];
  const teamNameRows = resolvedTeamIds.length
    ? (await db().prepare(`SELECT id,name FROM teams WHERE id IN (${resolvedTeamIds.map(() => "?").join(",")})`).bind(...resolvedTeamIds).all()).results as any[]
    : [];
  const teamNames = new Map(teamNameRows.map((row: any) => [row.id, row.name]));
  for (const game of games) {
    const pair = sources[game.key];
    if (!pair || !matchByKey[game.key]) continue;
    const resolved = pair.map(resolve), match = matchByKey[game.key];
    // The legacy schema requires both participant columns to be non-null.
    // Keep a dependency marker until its source is known; never write NULL.
    const stored = resolved.map((id, index) => id || match[index === 0 ? "home_team_id" : "away_team_id"] || `dependency:${game.key}:${index === 0 ? "home" : "away"}`);
    await db().prepare("UPDATE matches SET home_team_id=?,away_team_id=?,updated_at=? WHERE id=? AND status='scheduled' AND confirmed=0").bind(stored[0], stored[1], now(), match.id).run();
    const display = (id: string | null, source: any) => id ? (matches.find((item) => item.home_team_id === id || item.away_team_id === id)?.home_team_id === id ? null : null) : source.type === "GROUP_POSITION" ? `${source.position}th Group ${source.group}` : `${source.type === "MATCH_WINNER" ? "Winner" : "Loser"} ${source.match.replace("KO:", "")}`;
    const names = resolved.map((id, index) => id ? (teamNames.get(id) || id) : display(null, pair[index]));
    const updateData = (list: any[]) => list.map((item) => item.key === game.key ? { ...item, a: names[0], b: names[1], dependencies: pair } : item);
    data.consolation = updateData(data.consolation || []); data.championship = updateData(data.championship || []); data.finals = updateData(data.finals || []);
  }
  await db().prepare("UPDATE brackets SET data=?,updated_at=? WHERE id=?").bind(JSON.stringify(data), now(), bracket.id).run();
}
async function mayControlMatch(u: SessionUser | null) {
  if (!u) return false;
  return ["ADMIN", "SCOREBOARD"].includes(u.role);
}
async function mayViewMatch(u: SessionUser | null, matchId: string) {
  if (await mayControlMatch(u)) return true;
  // Teams may read the goal/incident timeline of matches they played in
  // (shown on their portal overview).
  if (u?.role === "TEAM") {
    if (!u.teamId) return false;
    const match: any = await db()
      .prepare("SELECT home_team_id,away_team_id FROM matches WHERE id=?")
      .bind(matchId)
      .first();
    return match?.home_team_id === u.teamId || match?.away_team_id === u.teamId;
  }
  if (u?.role !== "REFEREE") return false;
  const row: any = await db()
    .prepare("SELECT referee_ids FROM matches WHERE id=?")
    .bind(matchId)
    .first();
  return JSON.parse(row?.referee_ids || "[]").includes(u.id);
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ path?: string[] }> },
) {
  const parts = (await params).path || [],
    path = parts.join("/"),
    u = (await session(req)) as SessionUser;
  try {
    if (path === "mvp/candidates") {
      if (!permit(u, ["ADMIN", "REFEREE"])) return out({ error: u ? "Forbidden" : "Unauthorized" }, u ? 403 : 401);
      await ensureMvpSchema();
      await ensureConsentSchema();
      const tournament: any = await db().prepare("SELECT id FROM tournaments WHERE active=1 LIMIT 1").first();
      const settings: any = await db().prepare("SELECT * FROM mvp_settings WHERE tournament_id=?").bind(tournament?.id || "").first();
      const rows: any = (await db().prepare("SELECT dm.id,dm.name,dm.member_type,dm.player_role,dm.classification_points,dm.staff_role,dm.custom_staff_role,t.id team_id,t.name team_name FROM delegation_members dm JOIN teams t ON t.id=dm.team_id WHERE dm.member_type IN ('PLAYER','COACH','STAFF') AND dm.privacy_consent=1 ORDER BY t.name,dm.name").all()).results;
      const candidates = rows.flatMap((member: any) => {
        if (member.member_type === "PLAYER" && member.player_role === "KEEPER") return [{ ...member, category: "BEST_KEEPER" }];
        if (member.member_type === "PLAYER" && member.player_role === "T_STICK") return [{ ...member, category: "BEST_T_STICK" }];
        if (member.member_type === "PLAYER" && member.player_role === "HANDSTICK") return [{ ...member, category: Number(member.classification_points) < 3 ? "BEST_HANDSTICK_UNDER_3" : "BEST_HANDSTICK_3_PLUS" }];
        if (member.member_type === "COACH" || (member.member_type === "STAFF" && (member.staff_role === "HEAD_COACH" || (member.staff_role === "ASSISTANT_COACH" && settings?.assistant_coach_eligible !== 0)))) return [{ ...member, category: "BEST_COACH" }];
        return [];
      });
      const referees: any = (await db().prepare("SELECT id,name,'REFEREE' member_type,NULL team_id,NULL team_name FROM users WHERE role='REFEREE' AND active=1").all()).results;
      const votes: any = (await db().prepare("SELECT category,candidate_id,COUNT(*) votes FROM mvp_votes WHERE tournament_id=? GROUP BY category,candidate_id").bind(tournament?.id || "").all()).results;
      const voteSummary = votes.reduce((result: Record<string, Record<string, number>>, vote: any) => { (result[vote.category] ||= {})[vote.candidate_id] = Number(vote.votes || 0); return result; }, {});
      const voted: any = await db().prepare("SELECT COUNT(DISTINCT referee_id) count FROM mvp_votes WHERE tournament_id=?").bind(tournament?.id || "").first();
      const ownVotes: any[] = u?.role === "REFEREE" ? (await db().prepare("SELECT category FROM mvp_votes WHERE tournament_id=? AND referee_id=?").bind(tournament?.id || "", u.id).all()).results as any[] : [];
      return out({ enabled: settings?.enabled === 1, assistant_coach_eligible: settings?.assistant_coach_eligible !== 0, candidates, referees, voteSummary, voteProgress: { voted: Number(voted?.count || 0), total: referees.length }, votedCategories: ownVotes.map((vote) => vote.category) });
    }
    if (parts[0] === "files" && parts[1]) {
      const objectKey = parts.slice(1).join("/");
      if (!/^[A-Za-z0-9._-]{1,180}$/.test(objectKey)) return out({ error: "Invalid file reference" }, 400);
      await ensureMediaSchema();
      await ensureScheduleSchema();
      const fileUrl = `/api/files/${objectKey}`;
      const sponsorVariant = req.nextUrl.searchParams.get("variant") === "sponsor-480",
        practicalImageVariant = req.nextUrl.searchParams.get("variant") === "practical-960",
        sharedResource = sponsorVariant
          ? await db().prepare("SELECT id FROM links WHERE active=1 AND category='Sponsor' AND (url=? OR dark_url=?) LIMIT 1").bind(fileUrl, fileUrl).first()
          : practicalImageVariant
            ? await db().prepare("SELECT id FROM tournaments WHERE active=1 AND (venue_image=? OR hotel_image=?) LIMIT 1").bind(fileUrl, fileUrl).first()
            : await db().prepare("SELECT id FROM links WHERE active=1 AND (url=? OR dark_url=?) UNION ALL SELECT id FROM teams WHERE logo=? OR team_photo=? UNION ALL SELECT id FROM delegation_members WHERE photo=? AND privacy_consent=1 AND photo_consent=1 UNION ALL SELECT id FROM users WHERE photo=? AND role='REFEREE' AND active=1 UNION ALL SELECT id FROM tournaments WHERE active=1 AND (venue_image=? OR hotel_image=?) LIMIT 1").bind(fileUrl, fileUrl, fileUrl, fileUrl, fileUrl, fileUrl, fileUrl, fileUrl).first();
      let teamResource: unknown = null;
      if (u?.role === "TEAM" && u.teamId) {
        teamResource = await db().prepare("SELECT id FROM teams WHERE id=? AND (logo=? OR team_photo=?) UNION ALL SELECT id FROM delegation_members WHERE team_id=? AND photo=? LIMIT 1").bind(u.teamId, fileUrl, fileUrl, u.teamId, fileUrl).first();
      }
      const keyOwned = Boolean(u && objectKey.startsWith(`${u.id}-`));
      if (!sharedResource && !teamResource && !(u?.role === "ADMIN") && !keyOwned)
        return out({ error: u ? "Forbidden" : "Unauthorized" }, u ? 403 : 401);
      const object = await readBlob(objectKey);
      if (!object) return new NextResponse("Not found", { status: 404 });
      const owned = Boolean(u && (object.customMetadata?.owner === u.id || (!object.customMetadata?.owner && keyOwned)));
      if (keyOwned && object.customMetadata?.owner && object.customMetadata.owner !== u?.id && !sharedResource && !teamResource && u?.role !== "ADMIN")
        return out({ error: "Forbidden" }, 403);
      if (!sharedResource && !teamResource && u?.role !== "ADMIN" && !owned)
        return out({ error: u ? "Forbidden" : "Unauthorized" }, u ? 403 : 401);
      if ((sponsorVariant || practicalImageVariant) && !sharedResource) return new NextResponse("Not found", { status: 404 });
      if ((sponsorVariant || practicalImageVariant) && ["image/jpeg", "image/png", "image/webp"].includes(object.contentType || "")) {
        try {
          const source = Buffer.from(await new Response(object.body).arrayBuffer()),
            optimized = sponsorVariant ? await optimizeSponsorLogo(source) : await optimizePracticalImage(source);
          const responseBody = new ArrayBuffer(optimized.byteLength);
          new Uint8Array(responseBody).set(optimized);
          return new NextResponse(responseBody, {
            headers: {
              "Content-Type": "image/webp",
              "Cache-Control": "public, max-age=31536000, s-maxage=31536000, immutable",
              ...securityHeaders,
            },
          });
        } catch (error) {
          console.error(JSON.stringify({ event: sponsorVariant ? "sponsor_image_optimization_failed" : "practical_image_optimization_failed", objectKey, error: error instanceof Error ? error.name : "UnknownError" }));
          const fallback = await readBlob(objectKey);
          if (!fallback) return new NextResponse("Not found", { status: 404 });
          return new NextResponse(fallback.body, {
            headers: {
              "Content-Type": fallback.contentType || "application/octet-stream",
              "Cache-Control": "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800",
              ...securityHeaders,
            },
          });
        }
      }
      return new NextResponse(object.body, {
        headers: {
          "Content-Type": object.contentType || "application/octet-stream",
          ...(object.contentType === "application/pdf"
            ? { "Content-Disposition": object.contentDisposition || "attachment; filename=pcf-battle-document.pdf" }
            : object.contentDisposition
              ? { "Content-Disposition": object.contentDisposition }
              : {}),
          "Cache-Control": sharedResource ? "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800" : "private, no-store",
          ...securityHeaders,
        },
      });
    }
    if (path === "auth/me")
      return u ? out(u) : out({ error: "Unauthorized" }, 401);
    if (path === "schedule") {
      if (!permit(u, ["ADMIN"])) return out({ error: "Forbidden" }, 403);
      await ensureMvpSchema();
      await ensureScheduleSchema();
      const tournament: any = await db().prepare("SELECT id FROM tournaments WHERE active=1 LIMIT 1").first();
      if (!tournament) return out({ items: [] });
      const items = (await db().prepare("SELECT si.*, CASE WHEN si.item_type='match' THEN COALESCE(m.match_date,si.match_date) ELSE si.match_date END AS match_date, CASE WHEN si.item_type='match' THEN COALESCE(m.start_time,si.start_time) ELSE si.start_time END AS start_time, CASE WHEN si.item_type='match' THEN COALESCE(m.court,si.court) ELSE si.court END AS court, m.home_team_id,m.away_team_id,m.group_id,m.status,m.confirmed FROM schedule_items si LEFT JOIN matches m ON m.id=si.match_id WHERE si.tournament_id=? AND si.active=1 ORDER BY si.sort_order,si.start_time,si.id").bind(tournament.id).all()).results;
      return out({ items });
    }
    if (parts[0] === "teams" && parts[2] === "pdf" && parts[1]) {
      if (!permit(u, ["ADMIN"])) return out({ error: "Forbidden" }, 403);
      const team: any = await db().prepare("SELECT * FROM teams WHERE id=?").bind(parts[1]).first();
      if (!team) return out({ error: "Team not found" }, 404);
      const members = await list("delegation_members", "WHERE team_id=? AND COALESCE(role,'')!='REFEREE' AND COALESCE(member_type,'')!='REFEREE' ORDER BY role,number,name", [team.id]);
      const rooms = (await db().prepare("SELECT r.number,r.capacity,m.name FROM room_assignments ra JOIN rooms r ON r.id=ra.room_id JOIN delegation_members m ON m.id=ra.member_id WHERE m.team_id=? AND COALESCE(m.role,'')!='REFEREE' AND COALESCE(m.member_type,'')!='REFEREE' ORDER BY r.number,m.name").bind(team.id).all()).results as any[];
      const lines = ["PCF BATTLE · TEAM INFORMATION", "", team.name, `Group: ${team.group_id || "-"}`, `Contact person: ${team.contact_person || "-"}`, `Email: ${team.contact_email || "-"}`, `Tournament contact: ${team.emergency_contact_name || "-"}`, `Tournament contact phone: ${team.emergency_contact_phone || "-"}`, `WhatsApp: ${team.whatsapp || "-"}`, `Address: ${team.address || "-"}`, `Website: ${team.website || "-"}`, `Invoice requested: ${team.invoice_requested ? "Yes" : "No"}`, "", "DELEGATION OVERVIEW", ...members.map((member: any) => `${member.role}  #${member.number ?? "-"}  ${member.name}${member.dob ? `  | DOB: ${member.dob}` : ""}${member.classification_points ? `  | Classification: ${member.classification_points}` : ""}${member.player_role ? `  | Role: ${member.player_role}` : ""}`), "", "ROOM ALLOCATION", ...(rooms.length ? rooms.map((room: any) => `Room ${room.number}  ·  ${room.name}`) : ["No rooms assigned"]), "", `Generated: ${new Date().toLocaleString("en-BE")}`];
      return new NextResponse(simplePdf(lines), { headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${team.name.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}-team-info.pdf"`, "Cache-Control": "private, no-store" } });
    }
    if (path === "live-state") {
      const match: any = await db().prepare("SELECT * FROM matches WHERE status='live' ORDER BY updated_at DESC LIMIT 1").first();
      if (!match) return NextResponse.json({ match: null }, { headers: { "Cache-Control": "public, max-age=0, no-cache" } });
      match.referee_ids = JSON.parse(match.referee_ids || "[]");
      return NextResponse.json({ match }, { headers: { "Cache-Control": "public, max-age=0, no-cache" } });
    }
    if (path === "scoreboard-state") {
      if (!permit(u, ["ADMIN", "SCOREBOARD"]))
        return out({ error: "Forbidden" }, 403);
      const requestedId = req.nextUrl.searchParams.get("matchId"),
        match: any = requestedId
          ? await db().prepare("SELECT * FROM matches WHERE id=?").bind(requestedId).first()
          : await db().prepare("SELECT * FROM matches WHERE status='live' ORDER BY updated_at DESC LIMIT 1").first();
      if (!match) return out({ match: null, teams: [], goals: [] });
      match.referee_ids = JSON.parse(match.referee_ids || "[]");
      const teams = (await db().prepare("SELECT id,name,color,logo,team_photo,group_id FROM teams WHERE id IN (?,?)").bind(match.home_team_id, match.away_team_id).all()).results;
      const goals = (await db().prepare("SELECT ge.*,dm.name player_name,dm.number player_number,t.name team_name FROM goal_events ge JOIN delegation_members dm ON dm.id=ge.player_id JOIN teams t ON t.id=ge.team_id WHERE ge.match_id=? ORDER BY ge.created_at").bind(match.id).all()).results;
      const incidents = (await db().prepare("SELECT me.*,dm.name player_name,t.name team_name FROM match_events me LEFT JOIN delegation_members dm ON dm.id=me.player_id LEFT JOIN teams t ON t.id=me.team_id WHERE me.match_id=? AND me.type IN ('CARD','PENALTY') ORDER BY me.created_at").bind(match.id).all()).results;
      const settings = await db().prepare("SELECT match_duration_minutes,halftime_duration_minutes,scoreboard_background,scoreboard_accent,scoreboard_logo_scale,scoreboard_show_sponsors FROM tournaments WHERE id=?").bind(match.tournament_id).first();
      const sponsors = await list("links", "WHERE category='Sponsor' AND active=1 ORDER BY sort_order,title");
      return NextResponse.json({ match, teams, goals, incidents, settings, sponsors }, { headers: { "Cache-Control": "private, no-store" } });
    }
    if (path === "practical-data") {
      const cached = practicalDataCache;
      if (cached && cached.expiresAt > Date.now()) {
        return NextResponse.json(cached.payload, { headers: { "Cache-Control": "public, max-age=5, s-maxage=15, stale-while-revalidate=60" } });
      }
      await ensureMediaSchema();
      await ensureScheduleSchema();
      const [
        tournaments,
        teams,
        referees,
      ] = await Promise.all([
        list("tournaments", "ORDER BY active DESC,start_date DESC", [], "id,name,start_date,end_date,city,country,active,registration_mode,registration_enabled,live_enabled,show_tournament,show_referees,show_livestream,livestream_url,show_teams,show_matches,show_standings,show_brackets,show_statistics,show_about,show_gallery,gallery_url,public_message,opening_hours,hotel_name,hotel_address,hotel_image,hotel_checkin,hotel_checkout,hotel_accessibility_info,hotel_info,venue_name,venue_address,venue_image,parking_info,accessibility_info,catering_info,award_info,visitor_info,format_rules,pcf_battle_info,fixed_tournament_costs,single_room_supplement"),
        list("teams", "", [], "id,name,color,logo,team_photo,group_id"),
        db().prepare(
          "SELECT id,name,country,photo,NULL team_id,'USER' source FROM users WHERE role='REFEREE' AND active=1 ORDER BY name",
        ).all().then((result: any) => result.results),
      ]);
      const payload = { tournaments, teams, referees };
      practicalDataCache = { expiresAt: Date.now() + 5000, payload };
      return NextResponse.json(payload, { headers: { "Cache-Control": "public, max-age=5, s-maxage=15, stale-while-revalidate=60" } });
    }
    if (path === "public-home-data") {
      const cached = publicDataCache;
      if (cached && cached.expiresAt > Date.now()) {
        const payload = {
          tournaments: cached.payload.tournaments,
          teams: cached.payload.teams,
          links: cached.payload.links.filter((link: any) => link.category === "Sponsor" && link.active !== 0),
          matches: cached.payload.matches.filter((match: any) => match.status === "live").slice(0, 1),
          standings: [],
          brackets: [],
          schedule_items: [],
          referees: [],
          scorers: [],
          players: [],
        };
        return NextResponse.json(payload, { headers: { "Cache-Control": "public, max-age=5, s-maxage=15, stale-while-revalidate=60" } });
      }
      await ensureScheduleSchema();
      const [tournaments, teams, links, liveMatch] = await Promise.all([
        list("tournaments", "", [], "id,name,start_date,end_date,city,country,active,registration_mode,registration_enabled,live_enabled,show_tournament,show_referees,show_livestream,livestream_url,show_teams,show_matches,show_standings,show_brackets,show_statistics,show_about,show_gallery,public_message"),
        list("teams", "", [], "id,name,color,logo,group_id"),
        list("links", "WHERE category='Sponsor' AND active=1 ORDER BY sort_order,title", [], "id,title,url,dark_url,target_url,description,category,sort_order,active"),
        db().prepare("SELECT id,tournament_id,home_team_id,away_team_id,home_score,away_score,status,court,match_date,start_time,group_id,period,clock,clock_running,clock_started_at FROM matches WHERE tournament_id=(SELECT id FROM tournaments WHERE active=1 LIMIT 1) AND status='live' ORDER BY updated_at DESC LIMIT 1").first<any>(),
      ]);
      if (typeof liveMatch?.referee_ids === "string") {
        try { liveMatch.referee_ids = JSON.parse(liveMatch.referee_ids); } catch { liveMatch.referee_ids = []; }
      }
      const payload = {
        tournaments,
        teams,
        links,
        matches: liveMatch ? [liveMatch] : [],
        standings: [],
        brackets: [],
        schedule_items: [],
        referees: [],
        scorers: [],
        players: [],
      };
      return NextResponse.json(payload, { headers: { "Cache-Control": "public, max-age=5, s-maxage=15, stale-while-revalidate=60" } });
    }
    if (path === "public-data") {
      const cached = publicDataCache;
      if (cached && cached.expiresAt > Date.now()) {
        return NextResponse.json(cached.payload, { headers: { "Cache-Control": "public, max-age=5, s-maxage=15, stale-while-revalidate=60" } });
      }
      await ensureMediaSchema();
      // Tournament/delegation columns queried below are added by ensureScheduleSchema.
      // Keep the one-time schema repair before the uncached database read.
      await ensureScheduleSchema();
      const degraded: string[] = [];
      const safe = async <T,>(name: string, request: Promise<T>, fallback: T): Promise<T> =>
        request.catch(() => { degraded.push(name); return fallback; });
      const [
        tournaments,
        teams,
        matches,
        table,
        links,
        brackets,
        schedule_items,
        referees,
        scorers,
        players,
      ] = await Promise.all([
        safe("tournaments", list("tournaments", "", [], "id,name,start_date,end_date,city,country,active,registration_mode,registration_enabled,live_enabled,show_tournament,show_referees,show_livestream,livestream_url,show_teams,show_matches,show_standings,show_brackets,show_statistics,show_about,show_gallery,gallery_url,public_message,opening_hours,hotel_name,hotel_address,hotel_image,hotel_checkin,hotel_checkout,hotel_accessibility_info,hotel_info,venue_name,venue_address,venue_image,parking_info,accessibility_info,catering_info,award_info,visitor_info,format_rules,fixed_tournament_costs,single_room_supplement"), []),
        safe("teams", list("teams", "", [], "id,name,color,logo,team_photo,group_id"), []),
        safe("matches", db().prepare("SELECT id,tournament_id,home_team_id,away_team_id,home_score,away_score,status,confirmed,court,match_date,start_time,referee_ids,group_id,period,clock,clock_running,clock_started_at,scoreboard_mode,version,created_at,updated_at FROM matches WHERE tournament_id=(SELECT id FROM tournaments WHERE active=1 LIMIT 1) AND (home_team_id IS NULL OR away_team_id IS NULL OR home_team_id<>away_team_id)").all().then((r: any) => r.results.map((x: any) => { for (const k of ["referee_ids"]) if (typeof x[k] === "string") try { x[k] = JSON.parse(x[k]); } catch {} return x; })), []),
        safe("standings", standings(), []),
        safe("links", list("links", "", [], "id,title,url,dark_url,target_url,description,category,sort_order,active"), []),
        safe("brackets", list("brackets", "", [], "id,active,mode,data,created_at,updated_at"), []),
        safe("schedule", db().prepare("SELECT id,tournament_id,item_type,match_id,label,match_date,start_time,duration_minutes,court,sort_order,active,created_at,updated_at FROM schedule_items WHERE active=1 AND tournament_id=(SELECT id FROM tournaments WHERE active=1 LIMIT 1) ORDER BY sort_order,id").all().then((r: any) => r.results), []),
        safe("referees", db()
          .prepare(
            "SELECT id,name,country,photo,NULL team_id,'USER' source FROM users WHERE role='REFEREE' AND active=1 ORDER BY name",
          )
          .all()
          .then((r: any) => r.results), []),
        safe("scorers", db()
          .prepare(
            "SELECT dm.id player_id,dm.name player_name,dm.number player_number,t.id team_id,t.name team_name,t.logo team_logo,COUNT(ge.id) goals FROM goal_events ge JOIN delegation_members dm ON dm.id=ge.player_id JOIN teams t ON t.id=ge.team_id JOIN matches m ON m.id=ge.match_id WHERE m.status IN ('live','finished') AND dm.privacy_consent=1 GROUP BY dm.id,dm.name,dm.number,t.id,t.name,t.logo ORDER BY goals DESC,dm.name ASC",
          )
          .all()
          .then((r: any) => r.results), []),
        safe("players", db().prepare("SELECT id,team_id,name,number,CASE WHEN photo_consent=1 THEN photo ELSE NULL END photo,role,staff_role FROM delegation_members WHERE privacy_consent=1 AND (role IN ('PLAYER','COACH') OR staff_role IN ('COACH','ASSISTANT_COACH')) ORDER BY team_id,number,name").all().then((r: any) => r.results), []),
      ]);
      const groupRows = (group: string) => (table as any[]).filter((row) => String(row.group_id || "").replace(/^group-/i, "").toUpperCase() === group);
      const groupA = groupRows("A"), groupB = groupRows("B");
      const expectedKnockout: Record<string, [string | undefined, string | undefined]> = {
        "KO:5a": [groupA[2]?.id, groupB[3]?.id],
        "KO:5b": [groupB[2]?.id, groupA[3]?.id],
        "KO:sf1": [groupA[0]?.id, groupB[1]?.id],
        "KO:sf2": [groupB[0]?.id, groupA[1]?.id],
      };
      for (const match of matches as any[]) {
        const expected = expectedKnockout[String(match.group_id || "")];
        if (!expected || match.status !== "scheduled" || match.confirmed || !expected[0] || !expected[1]) continue;
        if (match.home_team_id !== expected[0] || match.away_team_id !== expected[1]) {
          match.home_team_id = expected[0];
          match.away_team_id = expected[1];
        }
      }
      const payload = {
        tournaments,
        teams,
        matches,
        standings: table,
        links,
        brackets,
        schedule_items,
        referees,
        scorers,
        players,
        degraded,
      };
      publicDataCache = { expiresAt: Date.now() + 5000, payload };
      return NextResponse.json(payload, { headers: { "Cache-Control": "public, max-age=5, s-maxage=15, stale-while-revalidate=60" } });
    }
    if (path === "gallery") {
      const tournament: any = await db()
          .prepare("SELECT gallery_url FROM tournaments WHERE active=1 LIMIT 1")
          .first(),
        galleryUrl = String(tournament?.gallery_url || "").trim();
      if (!galleryUrl) return out({ photos: [] });
      const source = new URL(galleryUrl);
      let items: any[] = [];
      if (
        ["script.google.com", "script.googleusercontent.com"].includes(
          source.hostname,
        )
      ) {
        const response = await fetch(source.toString(), {
          headers: { Accept: "application/json" },
          cf: { cacheTtl: 300, cacheEverything: true },
        } as RequestInit);
        if (!response.ok)
          return out({ error: "Google Drive gallery unavailable" }, 502);
        const data: any = await response.json();
        items = Array.isArray(data)
          ? data
          : Array.isArray(data.photos)
            ? data.photos
            : Array.isArray(data.files)
              ? data.files
              : [];
      } else if (source.hostname === "drive.google.com") {
        const folderId =
          source.pathname.match(/\/folders\/([A-Za-z0-9_-]+)/)?.[1] ||
          source.searchParams.get("id") ||
          "";
        if (!/^[A-Za-z0-9_-]{10,200}$/.test(folderId))
          return out({ error: "The Google Drive folder link is invalid" }, 422);
        const response = await fetch(
          `https://drive.google.com/embeddedfolderview?id=${encodeURIComponent(folderId)}#grid`,
          { cf: { cacheTtl: 300, cacheEverything: true } } as RequestInit,
        );
        if (!response.ok)
          return out({ error: "Google Drive gallery unavailable" }, 502);
        const html = await response.text(),
          matches = [
            ...html.matchAll(
              /id="entry-([A-Za-z0-9_-]+)"[\s\S]*?<div class="flip-entry-title">([\s\S]*?)<\/div>/g,
            ),
          ],
          decode = (value: string) =>
            value
              .replace(/&amp;/g, "&")
              .replace(/&quot;/g, '"')
              .replace(/&#39;/g, "'")
              .replace(/&lt;/g, "<")
              .replace(/&gt;/g, ">");
        items = matches
          .map((match) => ({
            id: match[1],
            name: decode(match[2].replace(/<[^>]+>/g, "")),
          }))
          .filter((item) => /\.(jpe?g|png|webp|gif)$/i.test(item.name));
      } else
        return out(
          {
            error: "Use a shared Google Drive folder or Google Apps Script URL",
          },
          422,
        );
      const photos = items
        .map((item: any, index: number) => {
          const rawId = String(item.id || item.fileId || ""),
            url = String(
              item.url ||
                item.imageUrl ||
                item.webContentLink ||
                item.thumbnailUrl ||
                item.thumbnailLink ||
                "",
            ),
            id =
              rawId ||
              url.match(/[?&]id=([\w-]+)/)?.[1] ||
              url.match(/\/d\/([\w-]+)/)?.[1] ||
              "";
          return id
            ? {
                id,
                name: String(
                  item.name || item.title || `Tournament photo ${index + 1}`,
                ),
                url: `/api/gallery/image?id=${encodeURIComponent(id)}&v=2`,
                thumbnailUrl: `/api/gallery/image?id=${encodeURIComponent(id)}&thumbnail=1`,
              }
            : null;
        })
        .filter(Boolean);
      return NextResponse.json({ photos }, { headers: { "Cache-Control": "public, max-age=60, s-maxage=300, stale-while-revalidate=3600" } });
    }
    if (path === "gallery/image") {
      const id = req.nextUrl.searchParams.get("id") || "";
      if (!/^[A-Za-z0-9_-]{10,200}$/.test(id))
        return new NextResponse("Invalid image", { status: 400 });
      const thumbnail = req.nextUrl.searchParams.get("thumbnail") === "1",
        download = req.nextUrl.searchParams.get("download") === "1";
      const source = thumbnail
        ? `https://drive.google.com/thumbnail?id=${encodeURIComponent(id)}&sz=w1600`
        : `https://drive.google.com/uc?export=download&id=${encodeURIComponent(id)}`;
      const response = await fetch(source, {
          redirect: "follow",
          cf: { cacheTtl: thumbnail ? 86400 : 3600, cacheEverything: true },
        } as RequestInit),
        contentType = response.headers.get("content-type") || "";
      if (!response.ok || !contentType.startsWith("image/"))
        return new NextResponse("Image unavailable", { status: 502 });
      const headers: Record<string, string> = {
        "Content-Type": contentType,
        "Cache-Control": thumbnail
          ? "public, max-age=86400, stale-while-revalidate=604800"
          : download ? "private, no-store" : "public, max-age=3600, stale-while-revalidate=86400",
        "X-Content-Type-Options": "nosniff",
      };
      if (download)
        headers["Content-Disposition"] =
          `attachment; filename="pcf-battle-photo.${contentType.split("/")[1]?.split(";")[0] || "jpg"}"`;
      return new NextResponse(response.body, { headers });
    }
    if (path === "message-recipients") {
      if (!permit(u, ["ADMIN", "TEAM", "REFEREE"])) return out({ error: u ? "Forbidden" : "Unauthorized" }, u ? 403 : 401);
      const where =
        u.role === "ADMIN"
          ? "WHERE active=1 AND role IN ('TEAM','REFEREE')"
          : "WHERE active=1 AND role='ADMIN'";
      return out(await list("users", `${where} ORDER BY role,name`));
    }
    if (path === "messages") {
      if (!u) return out({ error: "Unauthorized" }, 401);
      await ensureMessagesSchema();
      const limit = Math.min(Math.max(Number(req.nextUrl.searchParams.get("limit") || 80), 1), 200);
      const before = req.nextUrl.searchParams.get("before");
      const query = String(req.nextUrl.searchParams.get("q") || "").trim();
      const filters = ["((m.sender_user_id=? AND m.deleted_by_sender=0) OR (m.recipient_user_id=? AND m.deleted_by_recipient=0))"];
      const values: unknown[] = [u.id, u.id];
      if (before) { filters.push("m.created_at < ?"); values.push(before); }
      if (query) { filters.push("(LOWER(m.body) LIKE ? OR LOWER(m.subject) LIKE ?)"); values.push(`%${query.toLowerCase()}%`, `%${query.toLowerCase()}%`); }
      const rows = (
        await db()
          .prepare(
            `SELECT m.*,su.name sender_name,su.role sender_role,ru.name recipient_name,ru.role recipient_role,rs.name reply_sender_name,rm.body reply_body,rm.deleted_by_sender reply_deleted_by_sender,rm.deleted_by_recipient reply_deleted_by_recipient FROM messages m LEFT JOIN messages rm ON rm.id=m.reply_to_message_id LEFT JOIN users rs ON rs.id=rm.sender_user_id JOIN users su ON su.id=m.sender_user_id JOIN users ru ON ru.id=m.recipient_user_id WHERE ${filters.join(" AND ")} ORDER BY m.created_at DESC LIMIT ${limit}`,
          )
          .bind(...values)
          .all()
      ).results;
      return out(rows);
    }
    if (path === "contacts") {
      if (!u) return out({ error: "Unauthorized" }, 401);
      await ensureContactsSchema();
      return out((await db().prepare("SELECT id,name,role,email,phone,whatsapp,emergency,sort_order,created_at,updated_at FROM organization_contacts ORDER BY sort_order,name").all()).results);
    }
    if (path === "preregistrations") {
      if (!permit(u, ["ADMIN"])) return out({ error: "Forbidden" }, 403);
      return out(await db().prepare("SELECT p.*,t.name tournament_name FROM preregistrations p LEFT JOIN tournaments t ON t.id=p.tournament_id ORDER BY p.created_at DESC").all().then((r: any) => r.results));
    }
    if (path === "standings") return out(await standings());
    if (path === "goal-events") {
      if (!permit(u, ["ADMIN", "SCOREBOARD"])) return out({ error: u ? "Forbidden" : "Unauthorized" }, u ? 403 : 401);
      const rows = (
        await db()
          .prepare(
            "SELECT ge.*,dm.name player_name,dm.number player_number,t.name team_name FROM goal_events ge JOIN delegation_members dm ON dm.id=ge.player_id JOIN teams t ON t.id=ge.team_id ORDER BY ge.created_at DESC",
          )
          .all()
      ).results;
      return out(rows);
    }
    if (parts[0] === "goal-events" && parts[1]) {
      if (!u) return out({ error: "Unauthorized" }, 401);
      if (!(await mayViewMatch(u, parts[1]))) return out({ error: "Forbidden" }, 403);
      const rows = (
        await db()
          .prepare(
            "SELECT ge.*,dm.name player_name,dm.number player_number,t.name team_name FROM goal_events ge JOIN delegation_members dm ON dm.id=ge.player_id JOIN teams t ON t.id=ge.team_id WHERE ge.match_id=? ORDER BY ge.created_at",
          )
          .bind(parts[1])
          .all()
      ).results;
      return out(rows);
    }
    if (parts[0] === "match-events" && parts[1]) {
      if (!u) return out({ error: "Unauthorized" }, 401);
      if (!(await mayViewMatch(u, parts[1])) && u.role !== "ADMIN")
        return out({ error: "Forbidden" }, 403);
      const rows = (
        await db()
          .prepare(
            "SELECT me.*,dm.name player_name,dm.number player_number,t.name team_name FROM match_events me LEFT JOIN delegation_members dm ON dm.id=me.player_id LEFT JOIN teams t ON t.id=me.team_id WHERE me.match_id=? ORDER BY me.created_at",
          )
          .bind(parts[1])
          .all()
      ).results;
      return out(rows);
    }
    if (path === "scorers") {
      await ensureConsentSchema();
      const rows = (
        await db()
          .prepare(
            "SELECT dm.id player_id,dm.name player_name,dm.number player_number,t.id team_id,t.name team_name,t.logo team_logo,COUNT(ge.id) goals FROM goal_events ge JOIN delegation_members dm ON dm.id=ge.player_id JOIN teams t ON t.id=ge.team_id JOIN matches m ON m.id=ge.match_id WHERE m.status IN ('live','finished') AND dm.privacy_consent=1 GROUP BY dm.id,dm.name,dm.number,t.id,t.name,t.logo ORDER BY goals DESC,dm.name ASC",
          )
          .all()
      ).results;
      return out(rows);
    }
    if (path === "referees") {
      await ensureConsentSchema();
      const rows = (
        await db()
          .prepare(
            "SELECT id,name,country,photo,NULL team_id,'USER' source FROM users WHERE role='REFEREE' AND active=1 ORDER BY name",
          )
          .all()
      ).results;
      return out(rows);
    }
    if (path === "delegation") {
      const matchId = String(req.nextUrl.searchParams.get("matchId") || "");
      if (!matchId && permit(u, ["ADMIN"])) return out(await list("delegation_members", "WHERE COALESCE(role,'')!='REFEREE' AND COALESCE(member_type,'')!='REFEREE'"));
      if (!matchId && permit(u, ["TEAM"])) return out(await list("delegation_members", "WHERE team_id=? AND COALESCE(role,'')!='REFEREE' AND COALESCE(member_type,'')!='REFEREE'", [u.teamId]));
      if (!permit(u, ["ADMIN", "SCOREBOARD"])) return out({ error: u ? "Forbidden" : "Unauthorized" }, u ? 403 : 401);
      if (!matchId) return out({ error: "Select a match to view its roster" }, 422);
      const match: any = await db().prepare("SELECT home_team_id,away_team_id FROM matches WHERE id=?").bind(matchId).first();
      if (!match) return out({ error: "Match not found" }, 404);
      const teamIds = [match.home_team_id, match.away_team_id].filter((id: unknown): id is string => typeof id === "string" && !/^(source:|dependency:|placeholder:)/.test(id));
      if (!teamIds.length) return out([]);
      const placeholders = teamIds.map(() => "?").join(",");
      const rows = await db().prepare(`SELECT id,team_id,name,number,role FROM delegation_members WHERE role='PLAYER' AND team_id IN (${placeholders}) ORDER BY team_id,number,name`).bind(...teamIds).all();
      return out(rows.results);
    }
    if (path === "team-selection") {
      if (!permit(u, ["ADMIN"])) return out({ error: u ? "Forbidden" : "Unauthorized" }, u ? 403 : 401);
      const rows = (
        await db()
          .prepare(
            "SELECT dm.*,t.name team_name,t.logo team_logo FROM delegation_members dm JOIN teams t ON t.id=dm.team_id WHERE dm.role='PLAYER' ORDER BY t.name,dm.number,dm.name",
          )
          .all()
      ).results;
      return out(rows);
    }
    if (path === "rooms") {
      if (!permit(u, ["ADMIN", "TEAM"])) return out({ error: u ? "Forbidden" : "Unauthorized" }, u ? 403 : 401);
      await ensureScheduleSchema();
      const rooms: any[] = await list(
          "rooms",
          u.role === "TEAM"
            ? "WHERE team_id=? ORDER BY number"
            : "ORDER BY number",
          u.role === "TEAM" ? [u.teamId] : [],
        ),
        where =
          u.role === "TEAM"
            ? "WHERE m.team_id=? AND COALESCE(m.role,'')!='REFEREE' AND COALESCE(m.member_type,'')!='REFEREE'"
            : "WHERE COALESCE(m.role,'')!='REFEREE' AND COALESCE(m.member_type,'')!='REFEREE'",
        values = u.role === "TEAM" ? [u.teamId] : [],
        a = (
          await db()
            .prepare(
              `SELECT ra.room_id,ra.member_id,m.name,m.team_id FROM room_assignments ra JOIN delegation_members m ON m.id=ra.member_id ${where}`,
            )
            .bind(...values)
            .all()
        ).results;
      return out(
        rooms.map((r) => ({
          ...r,
          assignments: a.filter((x: any) => x.room_id === r.id),
        })),
      );
    }
    if (path === "audit")
      return permit(u, ["ADMIN"])
        ? out(await list("audit_log", "ORDER BY created_at DESC LIMIT 100"))
        : out({ error: "Forbidden" }, 403);
    if (path === "tournament-checks") {
      if (!permit(u, ["ADMIN"])) return out({ error: "Forbidden" }, 403);
      await ensureScheduleSchema();
      const tournament: any = await db().prepare("SELECT * FROM tournaments WHERE active=1 LIMIT 1").first(),
        teams: any[] = await list("teams", "ORDER BY name"),
        matches: any[] = await list("matches", tournament ? "WHERE tournament_id=?" : "WHERE 1=0", tournament ? [tournament.id] : []),
        scheduleItems: any[] = tournament ? await list("schedule_items", "WHERE tournament_id=? AND active=1 ORDER BY sort_order", [tournament.id]) : [],
        members: any[] = await list("delegation_members", "WHERE COALESCE(role,'')!='REFEREE' AND COALESCE(member_type,'')!='REFEREE'"),
        issues: string[] = [];
      if (!tournament) issues.push("No public tournament edition is active");
      if (teams.length !== 8) issues.push(`${teams.length}/8 participating teams configured`);
      for (const group of ["A", "B"]) {
        const count = teams.filter((team: any) => String(team.group_id || "").replace("group-", "").toUpperCase() === group).length;
        if (count !== 4) issues.push(`Group ${group} contains ${count}/4 teams`);
      }
      for (const team of teams) {
        const players = members.filter((member: any) => member.team_id === team.id && member.role === "PLAYER");
        if (!players.length) issues.push(`${team.name} has no players`);
        if (!team.logo) issues.push(`${team.name} has no logo`);
        if (members.some((member: any) => member.team_id === team.id && !member.privacy_consent)) issues.push(`${team.name} has delegation members without privacy consent`);
      }
      const groupMatches = matches.filter((match: any) => ["A", "B", "group-A", "group-B"].includes(String(match.group_id)));
      if (groupMatches.length !== 12) issues.push(`${groupMatches.length}/12 required group matches configured`);
      const scheduledMatchIds = new Set(scheduleItems.filter((item: any) => item.item_type === "match" && item.match_id).map((item: any) => item.match_id));
      const unscheduledMatches = matches.filter((match: any) => match.status !== "cancelled" && !scheduledMatchIds.has(match.id));
      if (unscheduledMatches.length) issues.push(`${unscheduledMatches.length} match${unscheduledMatches.length === 1 ? "" : "es"} missing from the schedule`);
      const scheduleConflicts = tournament ? await validateScheduleItems(tournament.id, scheduleItems) : [];
      for (const conflict of scheduleConflicts.slice(0, 10)) issues.push(conflict.message);
      const bracket: any = tournament ? await db().prepare("SELECT data FROM brackets WHERE active=1 LIMIT 1").first() : null;
      if (matches.some((match: any) => String(match.group_id || "").toLowerCase().startsWith("ko:")) && !bracket) issues.push("Knockout matches exist without an active bracket");
      const pairs = new Set<string>();
      matches.forEach((match: any, index: number) => {
        const pair = [match.home_team_id, match.away_team_id].sort().join("|");
        if (pairs.has(pair) && ["A", "B", "group-A", "group-B"].includes(String(match.group_id))) issues.push(`${match.start_time || "TBD"}: duplicate group pairing`);
        pairs.add(pair);
        if ((match.referee_ids || []).length !== 2) issues.push(`${match.start_time || "TBD"}: two referees required`);
        matches.slice(index + 1).forEach((other: any) => {
          if (!match.start_time || match.start_time !== other.start_time || (match.match_date || "") !== (other.match_date || "")) return;
          if (match.court && match.court === other.court) issues.push(`${match.start_time}: ${match.court} is double-booked`);
          if ([match.home_team_id, match.away_team_id].some((id: string) => [other.home_team_id, other.away_team_id].includes(id))) issues.push(`${match.start_time}: a team is scheduled twice`);
        });
      });
      return out({ ready: issues.length === 0, issues: [...new Set(issues)], counts: { teams: teams.length, matches: matches.length } });
    }
    if (path === "stats") {
      if (!permit(u, ["ADMIN"])) return out({ error: "Forbidden" }, 403);
      const stats: any = {};
      for (const t of ["teams", "matches", "delegation_members", "rooms"]) {
        stats[t] =
          t === "delegation_members"
            ? (await db().prepare("SELECT COUNT(*) c FROM delegation_members WHERE COALESCE(role,'')!='REFEREE' AND COALESCE(member_type,'')!='REFEREE'").first<any>())?.c || 0
            : (await db().prepare(`SELECT COUNT(*) c FROM ${t}`).first<any>())?.c || 0;
      }
      stats.goals =
        (
          await db()
            .prepare(
              "SELECT COALESCE(SUM(home_score+away_score),0) c FROM matches WHERE status='finished'",
            )
            .first<any>()
        )?.c || 0;
      return out(stats);
    }
    if (path === "team-tournament-info") {
      if (!permit(u, ["TEAM"])) return out({ error: "Forbidden" }, 403);
      await ensureScheduleSchema();
      const [tournament, paymentDates] = await Promise.all([
        db().prepare("SELECT venue_name,venue_address,hotel_name,hotel_address FROM tournaments WHERE active=1 LIMIT 1").first<any>(),
        configuredFinanceDueDates(),
      ]);
      return out({ tournament, paymentDates });
    }
    if (path === "my-team") {
      if (!permit(u, ["TEAM"])) return out({ error: "Forbidden" }, 403);
      await ensureScheduleSchema();
      await ensureFinanceSchema();
      const [memberResult, roomResult, pricing, teamResult, matchResult] = await Promise.all([
        db().prepare("SELECT * FROM delegation_members WHERE team_id=? AND COALESCE(role,'')!='REFEREE' AND COALESCE(member_type,'')!='REFEREE'").bind(u.teamId).all(),
        db().prepare("SELECT ra.room_id,ra.member_id,r.number,m.name FROM room_assignments ra JOIN rooms r ON r.id=ra.room_id JOIN delegation_members m ON m.id=ra.member_id WHERE m.team_id=? AND COALESCE(m.role,'')!='REFEREE' AND COALESCE(m.member_type,'')!='REFEREE'").bind(u.teamId).all(),
        db().prepare("SELECT fixed_tournament_costs,single_room_supplement FROM tournaments WHERE active=1 LIMIT 1").first(),
        db().prepare("SELECT * FROM teams WHERE id=?").bind(u.teamId).first(),
        db().prepare("SELECT * FROM matches WHERE home_team_id=? OR away_team_id=?").bind(u.teamId, u.teamId).all(),
      ]);
      const members = memberResult.results as any[];
      const roomRows = roomResult.results as any[];
      const occupantsByRoom = new Map<string, number>();
      for (const room of roomRows) occupantsByRoom.set(room.room_id, (occupantsByRoom.get(room.room_id) || 0) + 1);
      const singleRooms = [...occupantsByRoom.values()].filter((occupants) => occupants === 1).length;
      const roomCost = roomRows.length * Number(pricing?.fixed_tournament_costs || 0) + singleRooms * Number(pricing?.single_room_supplement || 0);
      return out({
        team: teamResult,
        members,
        matches: matchResult.results,
        rooms: roomRows,
        roomCost,
      });
    }
    if (path === "team-review") {
      if (!u || !permit(u, ["ADMIN", "TEAM"])) return out({ error: "Forbidden" }, 403);
      const requestedTeam = new URL(req.url).searchParams.get("team_id") || u.teamId;
      if (u.role === "TEAM" && requestedTeam !== u.teamId) return out({ error: "Forbidden" }, 403);
      const review = await buildTeamReview(String(requestedTeam || ""));
      return review ? out(review) : out({ error: "Team not found" }, 404);
    }
    if (path === "team-onboarding") {
      if (!u || !permit(u, ["ADMIN", "TEAM"])) return out({ error: "Forbidden" }, 403);
      await Promise.all([ensureScheduleSchema(), ensureFinanceSchema()]);
      const requestedTeam = new URL(req.url).searchParams.get("team_id") || u.teamId;
      if (u.role === "TEAM" && requestedTeam !== u.teamId) return out({ error: "Forbidden" }, 403);
      const status = await buildOnboardingStatus(String(requestedTeam || ""));
      return status ? out(status) : out({ error: "Team not found" }, 404);
    }
    if (path === "team-onboardings") {
      if (!permit(u, ["ADMIN"])) return out({ error: "Forbidden" }, 403);
      await Promise.all([ensureScheduleSchema(), ensureFinanceSchema()]);
      const teams = (await db().prepare("SELECT id FROM teams ORDER BY name").all()).results as { id: string }[];
      const statuses = await buildOnboardingStatuses(teams.map((team) => team.id));
      return out(statuses);
    }
    if (path === "team-reviews") {
      if (!permit(u, ["ADMIN"])) return out({ error: "Forbidden" }, 403);
      const teams = (await db().prepare("SELECT * FROM teams ORDER BY name").all()).results as any[];
      return out(teams.map((team) => ({
        ...team,
        current_review_snapshot: makeRegistrationReviewSnapshot(team),
      })));
    }
    if (path === "finance") {
      if (!u || !permit(u, ["ADMIN", "TEAM"])) return out({ error: "Forbidden" }, 403);
      await ensureFinanceSchema();
      await ensureTeamPreparationSchema();
      const eligibleTeams: any[] = u.role === "TEAM"
        ? [{ id: u.teamId }]
        : (await db().prepare("SELECT id FROM teams").all()).results as any[];
      await Promise.all(eligibleTeams.map((team) => autoFinalizeExpiredDelegation(String(team.id || ""))));
      if (u.role === "TEAM" && u.teamId) await ensureFixedDepositInvoice(String(u.teamId), u);
      // The fixed deposit does not depend on Registration review or the final
      // delegation. Ensure it exists before returning the team payment summary.
      const settings: any = await db().prepare("SELECT * FROM finance_settings WHERE id='default'").first();
      if (settings && (!settings.final_due_days || settings.final_due_days === 90)) settings.final_due_days = 30;
      const where = u.role === "TEAM" ? "WHERE i.team_id=?" : "";
      const invoices: any[] = (await db().prepare(`SELECT i.*,t.name team_name FROM invoices i LEFT JOIN teams t ON t.id=i.team_id ${where} ORDER BY i.issued_at DESC`).bind(...(u.role === "TEAM" ? [u.teamId] : [])).all()).results as any[];
      invoices.forEach((invoice) => {
        if (invoice.invoice_type === "BALANCE" && !invoice.due_at) {
          invoice.due_at = "2027-03-01";
        }
      });
      const payments: any[] = (await db().prepare(`SELECT p.*,i.invoice_number FROM finance_payments p JOIN invoices i ON i.id=p.invoice_id ${u.role === "TEAM" ? "WHERE p.team_id=?" : ""} ORDER BY p.received_at DESC`).bind(...(u.role === "TEAM" ? [u.teamId] : [])).all()).results as any[];
      const costs: any[] = await list("payments", u.role === "TEAM" ? "WHERE team_id=? ORDER BY due_date,created_at" : "ORDER BY due_date,created_at", u.role === "TEAM" ? [u.teamId] : []);
      const teamRows: any[] = (await db().prepare(u.role === "TEAM" ? "SELECT id,name,delegation_status,confirmed_delegation_size,confirmed_player_count FROM teams WHERE id=?" : "SELECT id,name,delegation_status,confirmed_delegation_size,confirmed_player_count FROM teams ORDER BY name").bind(...(u.role === "TEAM" ? [u.teamId] : [])).all()).results as any[];
      const teamIds = teamRows.map((team) => team.id);
      const delegationSummary = [];
      if (teamIds.length) {
        const marks = teamIds.map(() => "?").join(",");
        const members: any[] = (await db().prepare(`SELECT id,team_id,member_type,role,unassigned_assistant,name,dob FROM delegation_members WHERE team_id IN (${marks}) AND COALESCE(role,'')!='REFEREE' AND COALESCE(member_type,'')!='REFEREE'`).bind(...teamIds).all()).results as any[];
        for (const team of teamRows) {
          const people = members.filter((member) => member.team_id === team.id), assistants = people.filter((member) => member.member_type === "ASSISTANT" || member.role === "ASSISTANT");
          const teamInvoices = invoices.filter((invoice) => invoice.team_id === team.id && invoice.status !== "cancelled"), activeInvoiceIds = new Set(teamInvoices.map((invoice) => invoice.id)), deposit = teamInvoices.find((invoice) => invoice.invoice_type === "DEPOSIT");
          const depositPaid = payments.filter((payment) => payment.invoice_id === deposit?.id).reduce((sum, payment) => sum + Number(payment.amount || 0), 0);
          const totalFee = roundMoney(people.length * PARTICIPATION_FEE), allPaid = payments.filter((payment) => payment.team_id === team.id && activeInvoiceIds.has(payment.invoice_id)).reduce((sum, payment) => sum + Number(payment.amount || 0), 0);
          const balanceInvoice = teamInvoices.find((invoice) => invoice.invoice_type === "BALANCE"), finalPaid = payments.filter((payment) => payment.invoice_id === balanceInvoice?.id).reduce((sum, payment) => sum + Number(payment.amount || 0), 0);
          let depositSnapshot: any = {};
          try { depositSnapshot = JSON.parse(String(deposit?.snapshot || "{}")); } catch {}
          const depositStatus = depositPaid >= FIXED_DEPOSIT ? "Paid" : brusselsDate() > DEPOSIT_DEADLINE ? "Overdue" : "Pending";
          const finalAmount = Math.max(0, totalFee - depositPaid), finalStatus = finalAmount === 0 ? "No balance due" : finalPaid >= finalAmount ? "Paid" : brusselsDate() > FINAL_PAYMENT_DEADLINE ? "Overdue" : "Pending";
          const invoiceTotal = teamInvoices.reduce((sum, invoice) => sum + Number(invoice.total_amount || 0), 0);
          const depositDiscrepancy = Boolean(deposit && (Number(deposit.total_amount) !== FIXED_DEPOSIT || depositSnapshot.fixed_deposit_review_required));
          delegationSummary.push({ team_id: team.id, team_name: team.name, delegation_status: team.delegation_status || "Draft", delegation_size: people.length, confirmed_delegation_size: team.confirmed_delegation_size, players: people.filter((member) => member.member_type === "PLAYER" || member.role === "PLAYER").length, confirmed_player_count: team.confirmed_player_count, assigned_assistants: assistants.filter((member) => !Number(member.unassigned_assistant || 0)).length, unassigned_assistants: assistants.filter((member) => Number(member.unassigned_assistant || 0)).length, assistant_details_status: assistants.every((member) => !Number(member.unassigned_assistant || 0) && Boolean(member.name && member.dob)) ? "Complete" : "Incomplete", fixed_deposit: FIXED_DEPOSIT, confirmed_deposit_payment: roundMoney(depositPaid), deposit_invoice_discrepancy: depositDiscrepancy, room_adjustment_review_required: Boolean(depositSnapshot.room_adjustment_review_required), assistant_review_required: brusselsDate() > ASSISTANT_DETAILS_DEADLINE && assistants.some((member) => Number(member.unassigned_assistant || 0)), total_participation_fee: totalFee, estimated_or_confirmed_remaining_balance: roundMoney(finalAmount), total_outstanding: roundMoney(Math.max(0, invoiceTotal - allPaid)), overpayment: roundMoney(Math.max(0, depositPaid - totalFee)), deposit_status: depositStatus, final_payment_status: finalStatus });
        }
      }
      return out({ settings, invoices, payments, costs, delegation_summary: delegationSummary });
    }
    const table = mapName(parts[0]);
    if (resources[table]) {
      if (!u) return out({ error: "Unauthorized" }, 401);
      if (["users", "payments", "invites", "preregistrations"].includes(table) && !permit(u, ["ADMIN"]))
        return out({ error: "Forbidden" }, 403);
      if (["teams", "users", "links"].includes(table)) await ensureMediaSchema();
      if (table === "delegation_members") await ensureConsentSchema();
      if (table === "teams" || table === "delegation_members") await ensureTeamPreparationSchema();
      if (["teams", "delegation_members"].includes(table) && ["ADMIN", "TEAM"].includes(u.role)) {
        const eligibleTeams: any[] = u.role === "TEAM"
          ? [{ id: u.teamId }]
          : (await db().prepare("SELECT id FROM teams").all()).results as any[];
        await Promise.all(eligibleTeams.map((team) => autoFinalizeExpiredDelegation(String(team.id || ""))));
      }
      if (table === "teams") {
        if (u.role === "TEAM") return out(await list(table, "WHERE id=?", [u.teamId]));
        if (u.role === "ADMIN") return out(await list(table));
        if (["SCOREBOARD", "REFEREE"].includes(u.role))
          return out((await db().prepare("SELECT id,name,color,logo,team_photo,group_id FROM teams ORDER BY name").all()).results);
        return out({ error: "Forbidden" }, 403);
      }
      if (table === "delegation_members") {
        if (u.role === "TEAM") return out(await list(table, "WHERE team_id=? AND COALESCE(role,'')!='REFEREE' AND COALESCE(member_type,'')!='REFEREE'", [u.teamId]));
        if (u.role === "ADMIN") return out(await list(table, "WHERE COALESCE(role,'')!='REFEREE' AND COALESCE(member_type,'')!='REFEREE'"));
        return out({ error: "Forbidden" }, 403);
      }
      // Every role's match list carries referee_names (the match cards show them);
      // previously only the admin branch added them, so other portals said "Not assigned".
      const withRefereeNames = async (matches: any[]) => {
        const referees = await list("users", "WHERE role='REFEREE' AND active=1");
        const delegationReferees = await list("delegation_members", "WHERE role='REFEREE'");
        const officials = [...referees, ...delegationReferees];
        return matches.map((match: any) => ({ ...match, referee_names: (match.referee_ids || []).map((id: string) => officials.find((referee: any) => referee.id === id)?.name).filter(Boolean) }));
      };
      if (table === "matches") {
        if (u.role === "REFEREE") {
          const assigned = (await list(table)).filter(
            (match: any) => Array.isArray(match.referee_ids) && match.referee_ids.includes(u.id),
          );
          return out(await withRefereeNames(assigned));
        }
        if (u.role === "TEAM" || u.role === "SCOREBOARD") return out(await withRefereeNames(await list(table, "WHERE tournament_id=(SELECT id FROM tournaments WHERE active=1 LIMIT 1)")));
        if (u.role !== "ADMIN") return out({ error: "Forbidden" }, 403);
      }
      if (table === "tournaments") {
        if (u.role === "SCOREBOARD") return out((await db().prepare("SELECT id,name,active,match_duration_minutes,halftime_duration_minutes,scoreboard_background,scoreboard_accent,scoreboard_logo_scale,scoreboard_show_sponsors,show_livestream,livestream_url FROM tournaments WHERE active=1").all()).results);
        if (u.role !== "ADMIN") return out({ error: "Forbidden" }, 403);
      }
      if (table === "links" && u.role !== "ADMIN")
        return out((await list(table, "WHERE active=1 ORDER BY sort_order,title", [], "id,title,url,dark_url,target_url,description,category,sort_order,active")));
      if (u.role !== "ADMIN") return out({ error: "Forbidden" }, 403);
      if (table === "users") {
        await ensureMfaSchema();
        return out((await db().prepare("SELECT u.id,u.email,u.role,u.name,u.team_id,u.country,u.photo,NULL AS phone,NULL AS whatsapp,u.active,u.created_at,u.updated_at,CASE WHEN u.role='ADMIN' THEN COALESCE(u.mfa_enabled,0) ELSE NULL END AS mfa_enabled,t.name team_name,t.phone team_phone FROM users u LEFT JOIN teams t ON t.id=u.team_id ORDER BY u.role,u.name").all()).results);
      }
      const rows = await list(table);
      if (table !== "matches") return out(rows);
      return out(await withRefereeNames(rows));
    }
    return out({ error: "Not found" }, 404);
  } catch (error: unknown) {
    logServerError(req, error);
    return out({ error: "The requested data is temporarily unavailable. Please try again." }, 503);
  }
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ path?: string[] }> },
) {
  if (!acceptsMutation(req)) return out({ error: "Cross-site request blocked" }, 403);
  const parts = (await params).path || [],
    path = parts.join("/"),
    practicalImageMatch = /^tournaments\/([A-Za-z0-9_-]{1,100})\/practical-images\/(venue|hotel)$/.exec(path),
    contentLength = Number(req.headers.get("content-length") || 0);
  if (path !== "uploads" && !practicalImageMatch && contentLength > MAX_JSON_BODY_BYTES) return out({ error: "Request body is too large" }, 413);
  if ((path === "uploads" || practicalImageMatch) && contentLength > MAX_UPLOAD_BODY_BYTES) return out({ error: "Upload must be 4 MB or smaller" }, 413);
  const bodyResult = path === "uploads" || practicalImageMatch ? { ok: true as const, value: {} } : await readJsonObject(req);
  if (!bodyResult.ok) return out({ error: bodyResult.error }, bodyResult.status);
  const body: any = bodyResult.value,
    u = (await session(req)) as SessionUser;
  try {
    if (["delegation/approve", "delegation/reopen"].includes(path)) {
      if (!u || !permit(u, ["ADMIN", "TEAM"])) return out({ error: "Forbidden" }, 403);
      await ensureTeamPreparationSchema();
      const teamId = String(u.role === "TEAM" ? u.teamId : body.team_id || "");
      if (!teamId) return out({ error: "Choose a team" }, 422);
      const outcome = await db().transaction(async (transaction) => {
        const team: any = await transaction.prepare("SELECT id,delegation_status,delegation_exception_open FROM teams WHERE id=?").bind(teamId).first();
        if (!team) return { kind: "not_found" as const };
        if (u.role !== "ADMIN") return { kind: "forbidden" as const };
        if (path === "delegation/approve") {
          const canApprove = team.delegation_status === "Pending Approval" || team.delegation_status === "Draft" && (brusselsDate() > FINAL_DELEGATION_DEADLINE || Number(team.delegation_exception_open || 0) === 1);
          if (!canApprove) return { kind: "not_pending" as const };
          const total: any = await transaction.prepare("SELECT COUNT(*) count FROM delegation_members WHERE team_id=? AND COALESCE(role,'')!='REFEREE' AND COALESCE(member_type,'')!='REFEREE'").bind(teamId).first();
          const players: any = await transaction.prepare("SELECT COUNT(*) count FROM delegation_members WHERE team_id=? AND (member_type='PLAYER' OR role='PLAYER')").bind(teamId).first();
          const size = Number(total?.count || 0), playerCount = Number(players?.count || 0);
          if (size < 1 || size > 16 || playerCount > 8) return { kind: "invalid_size" as const };
          const confirmedAt = now();
          const approved = await transaction.prepare("UPDATE teams SET delegation_status='Confirmed',delegation_confirmed_at=?,confirmed_delegation_size=?,confirmed_player_count=?,delegation_exception_open=0,updated_at=? WHERE id=? AND delegation_status=?").bind(confirmedAt, size, playerCount, confirmedAt, teamId, team.delegation_status).run();
          return approved.meta.changes ? { kind: "approved" as const } : { kind: "not_pending" as const };
        }
        await transaction.prepare("UPDATE teams SET delegation_status='Draft',delegation_confirmed_at=NULL,delegation_exception_open=1,updated_at=? WHERE id=?").bind(now(), teamId).run();
        return { kind: "reopened" as const };
      });
      if (outcome.kind === "not_found") return out({ error: "Team not found" }, 404);
      if (outcome.kind === "invalid_size") return out({ error: "The delegation must contain 1–16 members and no more than 8 players" }, 422);
      if (outcome.kind === "forbidden") return out({ error: "Administrator access required" }, 403);
      if (outcome.kind === "not_pending") return out({ error: "The Final Delegation List is not pending approval" }, 409);
      const balance = path === "delegation/approve" ? await syncConfirmedBalanceInvoice(teamId, u) : null;
      await log(u, path === "delegation/approve" ? "APPROVE_FINAL_DELEGATION" : "REOPEN_DELEGATION", "team", teamId);
      return out({ ok: true, status: path === "delegation/approve" ? "Confirmed" : "Draft", balance });
    }
    if (path === "uploads/prepare") {
      if (!permit(u, ["ADMIN", "TEAM", "REFEREE"])) return out({ error: u ? "Forbidden" : "Unauthorized" }, u ? 403 : 401);
      const contentType = String(body.contentType || ""),
        fileSize = Number(body.size),
        originalName = String(body.name || "").trim();
      if (!originalName) return out({ error: "Choose a file to upload" }, 422);
      if (!DIRECT_UPLOAD_CONTENT_TYPES.has(contentType))
        return out({ error: "Only valid JPEG, PNG, WebP, GIF or PDF files are supported" }, 415);
      if (!Number.isSafeInteger(fileSize) || fileSize <= 0 || fileSize > MAX_DIRECT_UPLOAD_FILE_BYTES)
        return out({ error: "Files must be 10 MB or smaller" }, 413);
      const blobConfigured = Boolean(
        process.env.BLOB_READ_WRITE_TOKEN ||
          process.env.BLOB_STORE_ID ||
          process.env.VERCEL_OIDC_TOKEN,
      );
      if (!blobConfigured) return out({ error: "File storage is not available" }, 503);
      const cleanName = originalName.replace(/[^a-zA-Z0-9._-]/g, "-").slice(-80) || "upload",
        objectKey = `${u.id}-${uuid()}-${cleanName}`;
      if (!/^[A-Za-z0-9._-]{1,180}$/.test(objectKey))
        return out({ error: "The upload filename is invalid" }, 422);
      const validUntil = Date.now() + 15 * 60 * 1000,
        signedToken = await issueSignedToken({
          pathname: objectKey,
          operations: ["put"],
          allowedContentTypes: [contentType],
          maximumSizeInBytes: fileSize,
          validUntil,
        }),
        { presignedUrl } = await presignUrl(signedToken, {
          pathname: objectKey,
          operation: "put",
          access: "private",
          allowedContentTypes: [contentType],
          maximumSizeInBytes: fileSize,
          validUntil,
          allowOverwrite: false,
          addRandomSuffix: false,
        });
      return out({ pathname: objectKey, presignedUrl, contentType }, 201);
    }
    if (path === "uploads/verify") {
      if (!permit(u, ["ADMIN", "TEAM", "REFEREE"])) return out({ error: u ? "Forbidden" : "Unauthorized" }, u ? 403 : 401);
      const objectKey = String(body.pathname || ""),
        requestedType = String(body.contentType || "");
      if (!/^[A-Za-z0-9._-]{1,180}$/.test(objectKey) || !objectKey.startsWith(`${u.id}-`))
        return out({ error: "Invalid upload reference" }, 403);
      if (!DIRECT_UPLOAD_CONTENT_TYPES.has(requestedType))
        return out({ error: "Only valid JPEG, PNG, WebP or GIF files and PDF documents are supported" }, 415);
      const object = await readBlob(objectKey);
      if (!object?.body) return out({ error: "The uploaded file could not be found. Please try again." }, 404);
      const storedType = String(object.contentType || ""),
        signature = await readStreamPrefix(object.body);
      if (storedType !== requestedType || !hasAllowedFileSignatureBytes(storedType, signature)) {
        try {
          await deleteBlob(objectKey);
        } catch (error) {
          console.error(JSON.stringify({ event: "invalid_direct_upload_cleanup_failed", objectKey, error: error instanceof Error ? error.name : "UnknownError" }));
        }
        return out({ error: "The uploaded file is not a valid image or PDF" }, 415);
      }
      return out({
        url: `/api/files/${objectKey}`,
        name: String(body.name || objectKey).slice(0, 200),
        type: storedType,
      }, 201);
    }
    if (practicalImageMatch) {
      if (!permit(u, ["ADMIN"])) return out({ error: "Forbidden" }, 403);
      const [, tournamentId, slot] = practicalImageMatch,
        formResult = await readBoundedFormData(req);
      if (!formResult.ok) return out({ error: formResult.error }, formResult.status);
      const file = formResult.value.get("file");
      if (!(file instanceof File) || !file.size) return out({ error: "Choose an image to upload" }, 422);
      if (file.size > MAX_UPLOAD_FILE_BYTES) return out({ error: "Image must be 4 MB or smaller" }, 413);
      if (!["image/jpeg", "image/png", "image/webp", "image/gif"].includes(file.type) || !(await hasAllowedFileSignature(file)))
        return out({ error: "Upload a valid JPEG, PNG, WebP or GIF image" }, 415);
      await ensureMediaSchema();
      await ensureScheduleSchema();
      const column = slot === "venue" ? "venue_image" : "hotel_image",
        current: any = await db().prepare(`SELECT id,${column} image FROM tournaments WHERE id=?`).bind(tournamentId).first();
      if (!current) return out({ error: "Tournament edition not found" }, 404);
      const cleanName = file.name.replace(/[^a-zA-Z0-9._-]/g, "-").slice(-80) || `${slot}-photo`,
        objectKey = `practical-${slot}-${uuid()}-${cleanName}`;
      await writeBlob(objectKey, file.stream(), file.type, u.id);
      const image = `/api/files/${objectKey}`;
      try {
        const updated = await db().prepare(`UPDATE tournaments SET ${column}=?,updated_at=? WHERE id=?`).bind(image, now(), tournamentId).run();
        if (!updated.meta.changes) throw new Error("Tournament edition not found");
      } catch (error) {
        try { await deleteBlob(objectKey); } catch (cleanupError) {
          console.error(JSON.stringify({ event: "blob_cleanup_failed", objectKey, error: cleanupError instanceof Error ? cleanupError.name : "UnknownError" }));
        }
        throw error;
      }
      await removeUnreferencedBlob(current.image);
      await removeUnreferencedBlob(image);
      await log(u, "UPDATE", `tournament_${slot}_image`, tournamentId).catch((error) => {
        console.error(JSON.stringify({ event: "practical_image_audit_failed", tournamentId, error: error instanceof Error ? error.name : "UnknownError" }));
      });
      return out({ ok: true, image }, 201);
    }
    if (parts[0] === "teams" && parts[2] === "confirmation" && parts[1]) {
      if (!u || !permit(u, ["ADMIN", "TEAM"])) return out({ error: u ? "Forbidden" : "Unauthorized" }, u ? 403 : 401);
      if (u.role === "TEAM" && u.teamId !== parts[1]) return out({ error: "You can only confirm your own team" }, 403);
      const kind = body.kind === "rooms" ? "rooms" : "delegation",
        confirmed = body.confirmed ? 1 : 0,
        prefix = kind === "rooms" ? "rooms" : "delegation";
      if (!confirmed && u.role !== "ADMIN") return out({ error: "Only the organization can unlock a confirmation" }, 403);
      await ensureScheduleSchema();
      const exists: any = await db().prepare(`SELECT id,${prefix}_confirmed confirmed FROM teams WHERE id=?`).bind(parts[1]).first();
      if (!exists) return out({ error: "Team not found" }, 404);
      await db().prepare(`UPDATE teams SET ${prefix}_confirmed=?,${prefix}_confirmed_at=?,${prefix}_confirmed_by=?,updated_at=? WHERE id=?`).bind(confirmed, confirmed ? now() : null, confirmed ? u.id : null, now(), parts[1]).run();
      if (Number(exists.confirmed || 0) !== confirmed)
        await invalidateTeamConfirmationAfterEdit(parts[1]);
      await log(u, confirmed ? "CONFIRM" : "UNLOCK", `team_${kind}`, parts[1]);
      return out({ ok: true, kind, confirmed });
    }
    if (path === "team-review/confirm") {
      if (!u || u.role !== "TEAM" || !u.teamId) return out({ error: "Only a team account can submit this review" }, 403);
      const review = await buildTeamReview(String(u.teamId));
      if (!review) return out({ error: "Team not found" }, 404);
      if (["awaiting_admin", "approved_payment_open"].includes(String(review.team.review_status)))
        return out({ error: "Team information is already with the administrator or approved" }, 409);
      if (review.confirmationIssues.length) return out({ error: "Complete the required team information before submitting", issues: review.confirmationIssues }, 422);
      const submittedAt = now();
      const reviewedFields = ["id", "name", "address_country", "logo", "contact_person", "contact_email", "phone", "whatsapp", "invoice_requested", "billing_name", "billing_address", "billing_postal_code", "billing_city", "billing_country", "vat_number", "address"];
      const reviewedTeam = Object.fromEntries(reviewedFields.map((field) => [field, review.team[field] ?? null]));
      const snapshot = JSON.stringify({ team: reviewedTeam, submitted_at: submittedAt, submitted_by: u.id });
      await db().prepare("UPDATE teams SET review_status='awaiting_admin',review_snapshot=?,team_reviewed_at=?,team_reviewed_by=?,review_message=NULL,updated_at=? WHERE id=?").bind(snapshot, submittedAt, u.id, submittedAt, u.teamId).run();
      await log(u, "REGISTRATION_REVIEW_SUBMITTED", "team", String(u.teamId), { fields: reviewedFields });
      return out({ ok: true, status: "awaiting_admin" });
    }
    if (path === "matches/assign-referees") {
      if (!permit(u, ["ADMIN"])) return out({ error: "Forbidden" }, 403);
      const tournament: any = await db().prepare("SELECT id FROM tournaments WHERE active=1 LIMIT 1").first();
      if (!tournament) return out({ error: "No active tournament" }, 409);
      const officials = (await db().prepare("SELECT id,0 AS wheelchair_user FROM users WHERE role='REFEREE' AND active=1 ORDER BY name").all()).results as any[];
      if (officials.length < 2) return out({ error: "At least two referees are required" }, 422);
      const matches = (await db().prepare("SELECT id,referee_ids FROM matches WHERE tournament_id=? ORDER BY match_date,start_time,id").bind(tournament.id).all()).results as any[];
      const assignments: { id: string; referee_ids: string[] }[] = [];
      for (const match of matches) {
        const shuffled = [...officials].sort(() => Math.random() - 0.5);
        const selected = shuffled.find((first) => {
          const second = shuffled.find((candidate) => candidate.id !== first.id && !(first.wheelchair_user && candidate.wheelchair_user));
          return Boolean(second);
        });
        if (!selected) continue;
        const second = shuffled.find((candidate) => candidate.id !== selected.id && !(selected.wheelchair_user && candidate.wheelchair_user));
        if (!second) continue;
        const ids = [selected.id, second.id];
        await db().prepare("UPDATE matches SET referee_ids=?,updated_at=? WHERE id=?").bind(JSON.stringify(ids), now(), match.id).run();
        assignments.push({ id: match.id, referee_ids: ids });
      }
      await log(u, "RANDOM_REFEREES_ASSIGNED", "tournament", tournament.id, { count: assignments.length });
      return out({ ok: true, assignments });
    }
    if (path === "team-review/withdraw") {
      if (!u || u.role !== "TEAM" || !u.teamId) return out({ error: "Only a team account can withdraw its review" }, 403);
      const team: any = await db().prepare("SELECT review_status FROM teams WHERE id=?").bind(u.teamId).first();
      if (!team) return out({ error: "Team not found" }, 404);
      if (team.review_status !== "awaiting_admin") return out({ error: "This review can no longer be withdrawn" }, 409);
      await db().prepare("UPDATE teams SET review_status='information_incomplete',review_snapshot=NULL,approved_snapshot=NULL,team_reviewed_at=NULL,team_reviewed_by=NULL,admin_reviewed_at=NULL,admin_reviewed_by=NULL,review_message=NULL,withdrawal_reason=?,updated_at=? WHERE id=?").bind(String(body.reason || "Review withdrawn by team."), now(), u.teamId).run();
      await log(u, "TEAM_REVIEW_WITHDRAWN", "team", String(u.teamId));
      return out({ ok: true, status: "information_incomplete" });
    }
    if (path === "team-review/admin") {
      if (!permit(u, ["ADMIN"])) return out({ error: "Forbidden" }, 403);
      const teamId = String(body.team_id || ""), action = String(body.action || "");
      const team: any = await db().prepare("SELECT * FROM teams WHERE id=?").bind(teamId).first();
      if (!team) return out({ error: "Team not found" }, 404);
      if (action === "reopen") {
        if (!team.review_snapshot || !["awaiting_admin", "approved_payment_open"].includes(String(team.review_status))) return out({ error: "This team has no review that can be reopened" }, 409);
        await db().prepare("UPDATE teams SET review_status='information_incomplete',review_snapshot=NULL,approved_snapshot=NULL,team_reviewed_at=NULL,team_reviewed_by=NULL,admin_reviewed_at=NULL,admin_reviewed_by=NULL,review_message=NULL,withdrawal_reason=?,updated_at=? WHERE id=?").bind(String(body.reason || "Review withdrawn by administrator."), now(), teamId).run();
        await log(u, "ADMIN_REOPENED_REGISTRATION_REVIEW", "team", teamId);
        return out({ ok: true, status: "information_incomplete" });
      }
      if (action === "withdraw") {
        await db().prepare("UPDATE teams SET review_status='information_incomplete',review_snapshot=NULL,approved_snapshot=NULL,team_reviewed_at=NULL,team_reviewed_by=NULL,admin_reviewed_at=NULL,admin_reviewed_by=NULL,review_message=NULL,updated_at=? WHERE id=?").bind(now(), teamId).run();
        await log(u, "ADMIN_WITHDREW_TEAM_REVIEW", "team", teamId);
        return out({ ok: true, status: "information_incomplete" });
      }
      if (action !== "approve" && action !== "request_changes") return out({ error: "Choose approve or request_changes" }, 422);
      const review = await buildTeamReview(teamId);
      if (!review) return out({ error: "Team not found" }, 404);
      const reviewedAt = now();
      const latestSnapshot = makeRegistrationReviewSnapshot(review.team, reviewedAt, u.id);
      const expectedUpdatedAt = String(review.team.updated_at || "");
      if (action === "request_changes") {
        const message = String(body.message || "Please review the saved team details and update the highlighted items.");
        const changed = await db().prepare("UPDATE teams SET review_status='changes_requested',review_snapshot=?,approved_snapshot=NULL,admin_reviewed_at=?,admin_reviewed_by=?,review_message=?,updated_at=? WHERE id=? AND COALESCE(updated_at,'')=?").bind(latestSnapshot, reviewedAt, u.id, message, reviewedAt, teamId, expectedUpdatedAt).run();
        if (!changed.meta.changes) return out({ error: "Team details changed while you were reviewing. Refresh the list and review the latest version." }, 409);
        await log(u, "TEAM_REVIEW_CHANGES_REQUESTED", "team", teamId, { saved_at: review.team.updated_at || null });
        return out({ ok: true, status: "changes_requested" });
      }
      if (review.confirmationIssues.length) return out({ error: `Complete the required team details before approval: ${review.confirmationIssues.join("; ")}`, issues: review.confirmationIssues }, 422);
      const changed = await db().prepare("UPDATE teams SET review_status='approved_payment_open',review_snapshot=?,approved_snapshot=?,admin_reviewed_at=?,admin_reviewed_by=?,review_message=NULL,updated_at=? WHERE id=? AND COALESCE(updated_at,'')=?").bind(latestSnapshot, latestSnapshot, reviewedAt, u.id, reviewedAt, teamId, expectedUpdatedAt).run();
      if (!changed.meta.changes) return out({ error: "Team details changed while you were reviewing. Refresh the list and review the latest version." }, 409);
      await log(u, "REGISTRATION_REVIEW_APPROVED", "team", teamId, { saved_at: review.team.updated_at || null });
      const roomAdjustment = await syncRoomFinancialAdjustment(teamId);
      if (roomAdjustment) await log(u, roomAdjustment.cancelled ? "VOID_ROOM_FINANCIAL_ADJUSTMENT" : roomAdjustment.invoice_type === "ROOM_CREDIT" ? "ISSUE_ROOM_CREDIT" : "ISSUE_ROOM_ADJUSTMENT", "invoice", roomAdjustment.id, { team_id: teamId, amount: roomAdjustment.amount, cancelled: Boolean(roomAdjustment.cancelled) });
      return out({ ok: true, status: "approved_payment_open" });
    }
    if (path === "finance/settings") {
      if (!permit(u, ["ADMIN"])) return out({ error: "Forbidden" }, 403);
      if (await isRateLimited("finance-settings", req, 10, 15 * 60 * 1000)) return out({ error: "Too many finance changes. Try again later." }, 429);
      await ensureFinanceSchema();
      const password = String(body.password || "");
      const admin: any = await db().prepare("SELECT password FROM users WHERE id=? AND role='ADMIN' AND active=1").bind(u.id).first();
      if (!password || !admin || !(await verifyPassword(password, String(admin.password || ""))))
        return out({ error: "Confirm the change with your current admin password." }, 403);

      const fields = ["price_per_person","deposit_percentage","deposit_due_days","final_due_days","deposit_due_date","final_due_date","legal_name","address","vat_number","email","iban","bic","bank_name"];
      const fixedValues: Record<string, string | number> = { price_per_person: 325, deposit_percentage: 30, deposit_due_days: 30, final_due_days: 30, deposit_due_date: "2027-02-01", final_due_date: "2027-03-01" };
      const submittedFields = fields.filter((field) => Object.prototype.hasOwnProperty.call(body, field));
      if (!submittedFields.length) return out({ error: "No finance settings were supplied." }, 422);
      const cleanValues: Record<string, string | number | null> = {};
      for (const field of submittedFields) {
        if (field in fixedValues) {
          cleanValues[field] = fixedValues[field];
          continue;
        }
        const value = String(body[field] ?? "").trim();
        if (field === "iban") {
          const iban = normalizeIban(value);
          if (!isValidIban(iban)) return out({ error: "Enter a valid IBAN before saving." }, 422);
          cleanValues[field] = iban;
        } else if (field === "bic") {
          const bic = value.replace(/\s+/g, "").toUpperCase();
          if (bic && !/^[A-Z]{4}[A-Z]{2}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(bic)) return out({ error: "Enter a valid BIC or leave it blank." }, 422);
          cleanValues[field] = bic || null;
        } else {
          if (value.length > (field === "address" ? 500 : 254)) return out({ error: `The ${field.replaceAll("_", " ")} is too long.` }, 422);
          if (field === "email" && value && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return out({ error: "Enter a valid finance contact email." }, 422);
          cleanValues[field] = value || null;
        }
      }
      const updatedAt = now();
      await db().prepare(`UPDATE finance_settings SET ${submittedFields.map((field) => `${field}=?`).join(",")},updated_at=? WHERE id='default'`).bind(...submittedFields.map((field) => cleanValues[field]), updatedAt).run();
      if (submittedFields.includes("deposit_due_date"))
        await db().prepare("UPDATE invoices SET due_at=?,updated_at=? WHERE invoice_type='DEPOSIT' AND status NOT IN ('paid','cancelled')").bind(cleanValues.deposit_due_date, updatedAt).run();
      if (submittedFields.includes("final_due_date"))
        await db().prepare("UPDATE invoices SET due_at=?,updated_at=? WHERE invoice_type='BALANCE' AND status NOT IN ('paid','cancelled')").bind(cleanValues.final_due_date, updatedAt).run();
      await log(u, "UPDATE", "finance_settings", "default", { fields: submittedFields.sort(), sensitiveChange: submittedFields.some((field) => ["iban", "bic", "bank_name", "legal_name"].includes(field)) });
      return out({ ok: true });
    }
    if (path === "finance/ensure-deposit") {
      if (!permit(u, ["TEAM"]) || !u.teamId) return out({ error: "Forbidden" }, 403);
      await ensureFinanceSchema();
      const invoice = await ensureFixedDepositInvoice(String(u.teamId), u);
      if (!invoice) return out({ error: "Team was not found" }, 404);
      return out({ ok: true, invoice_id: invoice.id });
    }
    if (path === "finance/record-payment") {
      if (!permit(u, ["ADMIN"])) return out({ error: "Forbidden" }, 403);
      const invoiceId = String(body.invoice_id || ""), amount = roundMoney(Number(body.amount));
      if (!invoiceId || !Number.isFinite(amount) || amount <= 0) return out({ error: "Invoice and a positive amount are required" }, 422);
      await ensureFinanceSchema();
      await ensureTeamPreparationSchema();
      const idempotencyKey = String(body.idempotency_key || req.headers.get("Idempotency-Key") || "").trim();
      if (!idempotencyKey || idempotencyKey.length > 128) return out({ error: "A valid payment request key is required" }, 422);
      const reference = String(body.reference || "").trim();
      const note = String(body.note || "").trim();
      if (reference.length > 160 || note.length > 1000)
        return out({ error: "Payment reference or note is too long" }, 422);
      const receivedAt = body.received_at ? new Date(String(body.received_at)) : new Date();
      if (Number.isNaN(receivedAt.getTime())) return out({ error: "Enter a valid payment date" }, 422);
      const timestamp = now();
      const outcome = await db().transaction(async (transaction) => {
        const existingPayment: any = await transaction.prepare("SELECT id,invoice_id,amount FROM finance_payments WHERE idempotency_key=? LIMIT 1").bind(idempotencyKey).first();
        if (existingPayment) {
          if (existingPayment.invoice_id !== invoiceId || roundMoney(Number(existingPayment.amount)) !== amount)
            return { kind: "idempotency_conflict" as const };
          const existingPaid: any = await transaction.prepare("SELECT COALESCE(SUM(amount),0) total FROM finance_payments WHERE invoice_id=?").bind(invoiceId).first();
          const existingInvoice: any = await transaction.prepare("SELECT total_amount FROM invoices WHERE id=?").bind(invoiceId).first();
          const paid = roundMoney(Number(existingPaid?.total || 0));
          return {
            kind: "duplicate" as const,
            paymentId: existingPayment.id,
            paid,
            outstanding: roundMoney(Math.max(0, Number(existingInvoice?.total_amount || 0) - paid)),
          };
        }
        const invoice: any = await transaction.prepare("SELECT * FROM invoices WHERE id=?").bind(invoiceId).first();
        if (!invoice) return { kind: "not_found" as const };
        if (invoice.status === "cancelled") return { kind: "cancelled" as const };
        if (invoice.invoice_type === "ROOM_CREDIT") return { kind: "credit_note" as const };
        if (invoice.invoice_type === "BALANCE") {
          const teamStatus: any = await transaction.prepare("SELECT delegation_status FROM teams WHERE id=?").bind(invoice.team_id).first();
          if (teamStatus?.delegation_status !== "Confirmed") return { kind: "delegation_pending" as const };
        }
        const paid: any = await transaction.prepare("SELECT COALESCE(SUM(amount),0) total FROM finance_payments WHERE invoice_id=?").bind(invoiceId).first();
        const total = roundMoney(Number(invoice.total_amount));
        const paidBefore = roundMoney(Number(paid?.total || 0));
        const outstandingBefore = roundMoney(Math.max(0, total - paidBefore));
        const accountTotal: any = await transaction.prepare("SELECT COALESCE(SUM(total_amount),0) AS total FROM invoices WHERE team_id=? AND status!='cancelled'").bind(invoice.team_id).first();
        const accountPaid: any = await transaction.prepare("SELECT COALESCE(SUM(amount),0) AS total FROM finance_payments WHERE team_id=?").bind(invoice.team_id).first();
        const accountOutstanding = roundMoney(Math.max(0, Number(accountTotal?.total || 0) - Number(accountPaid?.total || 0)));
        if (amount > outstandingBefore || amount > accountOutstanding)
          return { kind: "overpayment" as const, outstanding: Math.min(outstandingBefore, accountOutstanding) };
        const paymentId = uuid();
        const paidTotal = roundMoney(paidBefore + amount);
        const status = paidTotal >= total ? "paid" : "partially_paid";
        await transaction.prepare("INSERT INTO finance_payments (id,invoice_id,team_id,amount,method,reference,received_at,note,idempotency_key,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)").bind(paymentId, invoiceId, invoice.team_id, amount, "BANK_TRANSFER", reference || null, receivedAt.toISOString(), note || null, idempotencyKey, timestamp, timestamp).run();
        await transaction.prepare("UPDATE invoices SET status=?,updated_at=? WHERE id=?").bind(status, timestamp, invoiceId).run();
        return {
          kind: "created" as const,
          paymentId,
          paid: paidTotal,
          outstanding: roundMoney(Math.max(0, total - paidTotal)),
        };
      });
      if (outcome.kind === "not_found") return out({ error: "Invoice not found" }, 404);
      if (outcome.kind === "cancelled") return out({ error: "This invoice has been cancelled" }, 409);
      if (outcome.kind === "credit_note") return out({ error: "A credit note cannot receive a payment" }, 409);
      if (outcome.kind === "delegation_pending") return out({ error: "The Final Delegation List must be locked before final payment can be recorded" }, 409);
      if (outcome.kind === "overpayment") return out({ error: "Payment exceeds the remaining invoice balance", outstanding: outcome.outstanding }, 422);
      if (outcome.kind === "idempotency_conflict") return out({ error: "This payment request key was already used for a different invoice or amount" }, 409);
      if (outcome.kind === "created" || outcome.kind === "duplicate") {
        const paidInvoice: any = await db().prepare("SELECT team_id,invoice_type,snapshot FROM invoices WHERE id=?").bind(invoiceId).first();
        if (paidInvoice?.invoice_type === "DEPOSIT" && await teamHasPaidDeposit(String(paidInvoice.team_id || ""))) {
          await syncConfirmedBalanceInvoice(String(paidInvoice.team_id), u);
          const roomAdjustment = await syncRoomFinancialAdjustment(String(paidInvoice.team_id));
          if (roomAdjustment) await log(u, roomAdjustment.cancelled ? "VOID_ROOM_FINANCIAL_ADJUSTMENT" : roomAdjustment.invoice_type === "ROOM_CREDIT" ? "ISSUE_ROOM_CREDIT" : "ISSUE_ROOM_ADJUSTMENT", "invoice", roomAdjustment.id, { team_id: paidInvoice.team_id, amount: roomAdjustment.amount, cancelled: Boolean(roomAdjustment.cancelled) });
        }
      }
      if (outcome.kind === "duplicate") return out({ ok: true, duplicate: true, payment_id: outcome.paymentId, paid: outcome.paid, outstanding: outcome.outstanding });
      await log(u, "RECORD_PAYMENT", "invoice", invoiceId, { paymentId: outcome.paymentId, amount });
      return out({ ok: true, payment_id: outcome.paymentId, paid: outcome.paid, outstanding: outcome.outstanding }, 201);
    }
    if (path === "finance/reset") {
      if (!permit(u, ["ADMIN"])) return out({ error: u ? "Forbidden" : "Unauthorized" }, u ? 403 : 401);
      if (await isRateLimited("finance-reset", req, 3, 60 * 60 * 1000)) return out({ error: "Too many reset attempts. Try again later." }, 429);
      await ensureFinanceSchema();
      const password = String(body.password || "");
      const admins = (await db().prepare("SELECT password FROM users WHERE role='ADMIN' AND active=1").all()).results as Array<{ password?: string }>;
      const valid = await Promise.all(admins.map((admin) => verifyPassword(password, String(admin.password || ""))));
      if (!valid.some(Boolean)) return out({ error: "Admin password is incorrect" }, 403);
      const paymentRows: any = await db().prepare("SELECT COUNT(*) count FROM finance_payments").first();
      const invoiceRows: any = await db().prepare("SELECT COUNT(*) count FROM invoices").first();
      const legacyRows: any = await db().prepare("SELECT COUNT(*) count FROM payments").first();
      await db().batch([
        db().prepare("DELETE FROM finance_payments"),
        db().prepare("DELETE FROM invoices"),
        db().prepare("DELETE FROM payments"),
      ]);
      await log(u, "RESET_FINANCE", "finance", "all", { financePayments: Number(paymentRows?.count || 0), invoices: Number(invoiceRows?.count || 0), legacyPayments: Number(legacyRows?.count || 0) });
      return out({ ok: true, deleted: { financePayments: Number(paymentRows?.count || 0), invoices: Number(invoiceRows?.count || 0), legacyPayments: Number(legacyRows?.count || 0) } });
    }
    if (path === "finance/issue") {
      if (!permit(u, ["ADMIN"])) return out({ error: "Forbidden" }, 403);
      await ensureFinanceSchema();
      await ensureTeamPreparationSchema();
      const teamId = String(body.team_id || ""), team: any = await db().prepare("SELECT id,name,delegation_status FROM teams WHERE id=?").bind(teamId).first();
      if (!team) return out({ error: "Team not found" }, 404);
      const invoiceType = String(body.invoice_type || "BALANCE").toUpperCase();
      if (invoiceType === "DEPOSIT") {
        const deposit = await ensureFixedDepositInvoice(teamId, u);
        return deposit ? out(deposit, 201) : out({ error: "Team was not found" }, 404);
      }
      if (!(["BALANCE", "PARTICIPATION"].includes(invoiceType))) return out({ error: "Choose a fixed deposit or final balance invoice" }, 422);
      if (team.delegation_status !== "Confirmed") return out({ error: "The Final Delegation List must be confirmed before a final balance invoice can be issued" }, 409);
      const deposit = await ensureFixedDepositInvoice(teamId, u);
      if (!deposit) return out({ error: "Team was not found" }, 404);
      await syncConfirmedBalanceInvoice(teamId, u);
      const balance: any = await db().prepare("SELECT id,invoice_number,total_amount FROM invoices WHERE team_id=? AND invoice_type='BALANCE' AND status!='cancelled' ORDER BY issued_at DESC LIMIT 1").bind(teamId).first();
      if (!balance) return out({ error: "A final balance invoice will be available once a deposit payment is confirmed" }, 409);
      return out({ id: balance.id, invoice_number: balance.invoice_number, amount: Number(balance.total_amount || 0) }, 200);
    }
    if (path === "mvp/settings") {
      if (!permit(u, ["ADMIN"])) return out({ error: "Forbidden" }, 403);
      await ensureMvpSchema();
      const tournament: any = await db().prepare("SELECT id FROM tournaments WHERE active=1 LIMIT 1").first();
      await db().prepare("INSERT INTO mvp_settings (tournament_id,enabled,assistant_coach_eligible) VALUES (?,?,?) ON CONFLICT(tournament_id) DO UPDATE SET enabled=excluded.enabled,assistant_coach_eligible=excluded.assistant_coach_eligible").bind(tournament.id, body.enabled ? 1 : 0, body.assistant_coach_eligible === false ? 0 : 1).run();
      return out({ ok: true });
    }
    if (path === "mvp/reset") {
      if (!permit(u, ["ADMIN"])) return out({ error: u ? "Forbidden" : "Unauthorized" }, u ? 403 : 401);
      await ensureMvpSchema();
      const password = String(body.password || "");
      const admins = (await db().prepare("SELECT password FROM users WHERE role='ADMIN' AND active=1").all()).results as Array<{ password?: string }>;
      const valid = await Promise.all(admins.map((admin) => verifyPassword(password, String(admin.password || ""))));
      if (!valid.some(Boolean)) return out({ error: "Admin password is incorrect" }, 403);
      const tournament: any = await db().prepare("SELECT id FROM tournaments WHERE active=1 LIMIT 1").first();
      if (!tournament) return out({ error: "No active tournament" }, 422);
      await db().prepare("DELETE FROM mvp_votes WHERE tournament_id=?").bind(tournament.id).run();
      await log(u, "RESET", "mvp_votes", tournament.id);
      return out({ ok: true });
    }
    if (path === "mvp/vote") {
      if (!permit(u, ["REFEREE"])) return out({ error: u ? "Only referees can vote" : "Unauthorized" }, u ? 403 : 401);
      await ensureMvpSchema();
      const tournament: any = await db().prepare("SELECT id FROM tournaments WHERE active=1 LIMIT 1").first();
      const settings: any = await db().prepare("SELECT * FROM mvp_settings WHERE tournament_id=?").bind(tournament?.id || "").first();
      if (!settings?.enabled) return out({ error: "MVP voting is not open" }, 409);
      const category = String(body.category || ""), candidateId = String(body.candidate_id || "");
      const allowed: any = category === "BEST_REFEREE"
        ? await db().prepare("SELECT id FROM users WHERE id=? AND role='REFEREE' AND active=1").bind(candidateId).first()
        : await db().prepare("SELECT id FROM delegation_members WHERE id=? AND member_type IN ('PLAYER','STAFF')").bind(candidateId).first();
      if (!allowed || !["BEST_KEEPER","BEST_T_STICK","BEST_HANDSTICK_UNDER_3","BEST_HANDSTICK_3_PLUS","BEST_COACH","BEST_REFEREE"].includes(category)) return out({ error: "Invalid MVP candidate" }, 422);
      const existing: any = await db().prepare("SELECT id FROM mvp_votes WHERE tournament_id=? AND referee_id=? AND category=?").bind(tournament.id, u.id, category).first();
      if (existing) return out({ error: "You have already voted in this category" }, 409);
      await db().prepare("INSERT INTO mvp_votes (id,tournament_id,referee_id,category,candidate_id,created_at) VALUES (?,?,?,?,?,?)").bind(uuid(), tournament.id, u.id, category, candidateId, now()).run();
      return out({ ok: true });
    }
    if (path === "admin/backup") {
      if (!permit(u, ["ADMIN"])) return out({ error: "Forbidden" }, 403);
      if (await isRateLimited("admin-backup", req, 5, 15 * 60 * 1000))
        return out({ error: "Too many backup attempts. Try again in 15 minutes." }, 429);
      const current: any = await db().prepare("SELECT password FROM users WHERE id=? AND role='ADMIN' AND active=1").bind(u.id).first();
      if (!current || !(await verifyPassword(String(body.password || ""), String(current.password || ""))))
        return out({ error: "Admin password is incorrect" }, 403);
      const tables = ["tournaments", "teams", "users", "delegation_members", "rooms", "room_assignments", "matches", "goal_events", "match_events", "payments", "groups", "brackets", "schedule_items", "links", "organization_contacts", "preregistrations", "audit_log"];
      const data: Record<string, any[]> = {};
      for (const table of tables) data[table] = await list(table);
      const backup = { exported_at: now(), format: "PCF_BATTLE_BACKUP_V1", data };
      await log(u, "EXPORT_BACKUP", "backup", "full", { tables: tables.length, records: Object.values(data).reduce((total, rows) => total + rows.length, 0) });
      return out({ ...backup, checksum: await sha(JSON.stringify(backup)) });
    }
    if (path === "admin/backup/validate") {
      if (!permit(u, ["ADMIN"])) return out({ error: "Forbidden" }, 403);
      const requiredTables = ["tournaments", "teams", "matches", "users", "audit_log"],
        issues = requiredTables.filter((table) => !body?.data || !Array.isArray(body.data[table])).map((table) => `Missing table: ${table}`),
        valid = body?.format === "PCF_BATTLE_BACKUP_V1" && issues.length === 0;
      return out({ valid, issues });
    }
    if (path === "schedule/repair") {
      if (!permit(u, ["ADMIN"])) return out({ error: "Forbidden" }, 403);
      await ensureMvpSchema();
      await ensureScheduleSchema();
      const tournament: any = await db().prepare("SELECT id FROM tournaments WHERE active=1 LIMIT 1").first();
      if (!tournament) return out({ items: [], repaired: false });
      const timestamp = now();
      const courtRows: any = await db().prepare("SELECT COUNT(*) count FROM matches WHERE tournament_id=? AND (court IS NULL OR court='' OR court!='Court 1')").bind(tournament.id).first();
      const scheduleCourtRows: any = await db().prepare("SELECT COUNT(*) count FROM schedule_items WHERE tournament_id=? AND active=1 AND (court IS NULL OR court='' OR court!='Court 1')").bind(tournament.id).first();
      await db().batch([
        db().prepare("UPDATE matches SET court='Court 1',updated_at=? WHERE tournament_id=? AND (court IS NULL OR court='' OR court!='Court 1')").bind(timestamp, tournament.id),
        db().prepare("UPDATE schedule_items SET court='Court 1',updated_at=? WHERE tournament_id=? AND active=1 AND (court IS NULL OR court='' OR court!='Court 1')").bind(timestamp, tournament.id),
      ]);
      const bracket: any = await db().prepare("SELECT data FROM brackets WHERE active=1 ORDER BY created_at DESC LIMIT 1").first();
      const legacyBreaks = parseJson<{ breaks?: any[] }>(bracket?.data, {})?.breaks || [];
      const existingBreaks = new Set(((await db().prepare("SELECT id FROM schedule_items WHERE tournament_id=? AND item_type='break'").bind(tournament.id).all()).results as any[]).map((row) => row.id));
      const breakRows = legacyBreaks.filter((item: any) => item?.id && !existingBreaks.has(item.id));
      if (breakRows.length) {
        const max: any = await db().prepare("SELECT COALESCE(MAX(sort_order),-1) value FROM schedule_items WHERE tournament_id=?").bind(tournament.id).first();
        for (const [index, item] of breakRows.entries()) await db().prepare("INSERT INTO schedule_items (id,tournament_id,item_type,label,match_date,start_time,duration_minutes,sort_order,active,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)").bind(item.id,tournament.id,"break",item.label||"Break",item.match_date||null,item.time||item.start_time||null,Number(item.duration||30),Number(max?.value||-1)+index+1,1,timestamp,timestamp).run();
      }
      const missing = (await db().prepare("SELECT m.id,m.match_date,m.start_time FROM matches m LEFT JOIN schedule_items si ON si.match_id=m.id AND si.active=1 WHERE m.tournament_id=? AND si.id IS NULL").bind(tournament.id).all()).results as any[];
      if (missing.length) {
        const max: any = await db().prepare("SELECT COALESCE(MAX(sort_order),-1) value FROM schedule_items WHERE tournament_id=?").bind(tournament.id).first();
        for (const [index, match] of missing.entries()) await db().prepare("INSERT INTO schedule_items (id,tournament_id,item_type,match_id,match_date,start_time,duration_minutes,sort_order,active,created_at,updated_at) SELECT ?,?, 'match',m.id,m.match_date,m.start_time,20,?,1,?,? FROM matches m WHERE m.id=? AND m.tournament_id=? AND NOT EXISTS (SELECT 1 FROM schedule_items si WHERE si.match_id=m.id AND si.active=1)").bind(uuid(),tournament.id,Number(max?.value||-1)+index+1,timestamp,timestamp,match.id,tournament.id).run();
      }
      const corrupt: any = (await db().prepare("SELECT id FROM matches WHERE tournament_id=? AND home_team_id=away_team_id AND confirmed=0").bind(tournament.id).all()).results;
      if (Number(courtRows?.count || 0) + Number(scheduleCourtRows?.count || 0) + breakRows.length + missing.length)
        await log(u, "REPAIR_SCHEDULE", "schedule", String(tournament.id), { courtMatches: Number(courtRows?.count || 0), courtItems: Number(scheduleCourtRows?.count || 0), importedBreaks: breakRows.length, scheduledMatches: missing.length });
      const items = (await db().prepare("SELECT si.*, CASE WHEN si.item_type='match' THEN COALESCE(m.match_date,si.match_date) ELSE si.match_date END AS match_date, CASE WHEN si.item_type='match' THEN COALESCE(m.start_time,si.start_time) ELSE si.start_time END AS start_time, CASE WHEN si.item_type='match' THEN COALESCE(m.court,si.court) ELSE si.court END AS court, m.home_team_id,m.away_team_id,m.group_id,m.status,m.confirmed FROM schedule_items si LEFT JOIN matches m ON m.id=si.match_id WHERE si.tournament_id=? AND si.active=1 ORDER BY si.sort_order,si.start_time,si.id").bind(tournament.id).all()).results;
      return out({ items, repaired: true, corrupt_matches: corrupt.map((match: any) => match.id) });
    }
    if (path === "schedule/items") {
      if (!permit(u, ["ADMIN"])) return out({ error: "Forbidden" }, 403);
      await ensureScheduleSchema();
      const tournament: any = await db().prepare("SELECT id FROM tournaments WHERE active=1 LIMIT 1").first();
      if (!tournament) return out({ error: "No active tournament" }, 422);
      const id = uuid();
      const max: any = await db().prepare("SELECT COALESCE(MAX(sort_order),-1) value FROM schedule_items WHERE tournament_id=?").bind(tournament.id).first();
      await db().prepare("INSERT INTO schedule_items (id,tournament_id,item_type,label,match_date,start_time,duration_minutes,court,sort_order,active,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)").bind(id,tournament.id,String(body.item_type || "break"),String(body.label || "Break"),body.match_date || null,body.start_time || null,Number(body.duration_minutes || 15),body.court || null,Number(max?.value || -1)+1,1,now(),now()).run();
      return out({ id }, 201);
    }
    if (parts[0] === "matches" && parts[2] === "confirm" && parts[1]) {
      if (!permit(u, ["ADMIN", "SCOREBOARD"])) return out({ error: "Forbidden" }, 403);
      await db().prepare("UPDATE matches SET confirmed=1,status='finished',clock_running=0,updated_at=? WHERE id=?").bind(now(), parts[1]).run();
      const confirmed: any = await db().prepare("SELECT tournament_id FROM matches WHERE id=?").bind(parts[1]).first();
      if (confirmed?.tournament_id) await resolveBracketProgression(confirmed.tournament_id);
      await log(u, "CONFIRM", "match", parts[1]);
      return out({ ok: true });
    }
    if (parts[0] === "matches" && parts[2] === "unlock" && parts[1]) {
      if (!permit(u, ["ADMIN", "SCOREBOARD"])) return out({ error: "Forbidden" }, 403);
      const admins = (await db().prepare("SELECT password FROM users WHERE role='ADMIN' AND active=1").all()).results as any[];
      const valid = await Promise.all(admins.map((admin) => verifyPassword(String(body.password || ""), admin.password)));
      if (!valid.some(Boolean)) return out({ error: "Admin password is incorrect" }, 403);
      await db().prepare("UPDATE matches SET confirmed=0,updated_at=? WHERE id=?").bind(now(), parts[1]).run();
      await log(u, "UNLOCK", "match", parts[1]);
      return out({ ok: true });
    }
    if (path === "preregister") {
      const t: any = await db()
        .prepare("SELECT * FROM tournaments WHERE active=1 LIMIT 1")
        .first();
      if (!t || t.registration_mode !== 1 || t.registration_enabled === 0)
        return out({ error: "Registrations are currently closed" }, 403);
      const clubName = String(body.club_name || "").trim().replace(/\s+/g, " "),
        email = String(body.email || "")
          .trim()
          .toLowerCase();
      if (clubName.length < 2 || clubName.length > 120 || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
        return out({ error: "Enter a club name and valid email address" }, 422);
      if (body.terms_accepted !== true)
        return out({ error: "You must accept the Terms & Conditions before registering" }, 422);
      if (await isRateLimited("preregister", req, 10, 60 * 60 * 1000))
        return out({ error: "Too many registration attempts. Please try again later." }, 429);
      try {
        await ensurePreregistrationSchema();
      } catch (error) {
        logServerError(req, error);
        return out({ error: "Registration is temporarily unavailable. Please try again shortly." }, 503);
      }
      try {
        const id = uuid();
        await db()
          .prepare(
            "INSERT INTO preregistrations (id,tournament_id,club_name,email,created_at) VALUES (?,?,?,?,?)",
          )
          .bind(id, t.id, clubName, email, now())
          .run();
        const emailSent = await sendAppEmail(
          req,
          email,
          "Registration received — PCF BATTLE",
          (origin) => registrationEmail(origin, clubName),
          { operation: "preregistration_confirmation", registrationId: id },
        );
        if (emailSent) await db().prepare("UPDATE preregistrations SET registration_confirmation_sent_at=? WHERE id=?").bind(now(), id).run();
        return out({ ok: true, id, emailSent }, 201);
      } catch (e: any) {
        if (/unique|constraint failed/i.test(String(e instanceof Error ? e.message : e)))
          return out({ error: "This email is already registered" }, 409);
        throw e;
      }
    }
    if (parts[0] === "preregistrations" && parts[2] === "confirmation" && parts[1]) {
      if (!permit(u, ["ADMIN"])) return out({ error: "Forbidden" }, 403);
      await ensurePreregistrationSchema();
      const row: any = await db().prepare("SELECT * FROM preregistrations WHERE id=?").bind(parts[1]).first();
      if (!row) return out({ error: "Registration not found" }, 404);
      const forceResend = body.force === true;
      if (row.registration_confirmation_sent_at && !forceResend) return out({ error: "The confirmation email has already been accepted by the email provider" }, 409);
      const claimedAt = now(), staleClaim = new Date(Date.now() - 10 * 60 * 1000).toISOString();
      const claim = await db().prepare("UPDATE preregistrations SET registration_confirmation_claimed_at=? WHERE id=? AND (registration_confirmation_sent_at IS NULL OR ?=1) AND (registration_confirmation_claimed_at IS NULL OR registration_confirmation_claimed_at<?)").bind(claimedAt, row.id, forceResend ? 1 : 0, staleClaim).run();
      if (!claim.meta.changes) return out({ error: "The confirmation email is already being sent" }, 409);
      const emailSent = await sendAppEmail(
        req,
        row.email,
        "Registration received — PCF BATTLE",
        (origin) => registrationEmail(origin, row.club_name),
        { operation: forceResend ? "preregistration_confirmation_resend" : "preregistration_confirmation", registrationId: row.id },
      );
      if (!emailSent) {
        await db().prepare("UPDATE preregistrations SET registration_confirmation_claimed_at=NULL WHERE id=? AND registration_confirmation_claimed_at=?").bind(row.id, claimedAt).run();
        return out({ error: "Email could not be sent. Check the Vercel email configuration and Resend delivery logs." }, 502);
      }
      await db().prepare("UPDATE preregistrations SET registration_confirmation_sent_at=?,registration_confirmation_claimed_at=NULL WHERE id=? AND registration_confirmation_claimed_at=?").bind(now(), row.id, claimedAt).run();
      await log(u, "RESEND_REGISTRATION_CONFIRMATION", "preregistration", row.id);
      return out({ ok: true, emailSent: true });
    }
    if (parts[0] === "preregistrations" && parts[2] === "select" && parts[1]) {
      if (!permit(u, ["ADMIN"])) return out({ error: "Forbidden" }, 403);
      await ensurePreregistrationSchema();
      const row: any = await db().prepare("SELECT * FROM preregistrations WHERE id=?").bind(parts[1]).first();
      if (!row) return out({ error: "Registration not found" }, 404);
      if (row.selected || row.selection_email_sent_at) return out({ error: "This team has already been selected" }, 409);
      const claimedAt = now(), staleClaim = new Date(Date.now() - 10 * 60 * 1000).toISOString();
      const claim = await db().prepare("UPDATE preregistrations SET decision_email_claimed_at=?,portal_invitation_claimed_at=? WHERE id=? AND selected=0 AND selection_email_sent_at IS NULL AND portal_invitation_sent_at IS NULL AND (decision_email_claimed_at IS NULL OR decision_email_claimed_at<?) AND (portal_invitation_claimed_at IS NULL OR portal_invitation_claimed_at<?)").bind(claimedAt, claimedAt, row.id, staleClaim, staleClaim).run();
      if (!claim.meta.changes) return out({ error: "Another registration update is already being sent" }, 409);
      let inviteData: { teamId: string; inviteId: string; code: string };
      try {
        inviteData = await db().transaction(async (transaction) => {
          const team: any = await transaction.prepare("SELECT id FROM teams WHERE lower(name)=lower(?) ORDER BY created_at,id LIMIT 1").bind(row.club_name).first();
          const teamId = team?.id || uuid(), timestamp = now();
          if (!team) await transaction.prepare("INSERT INTO teams (id,name,contact_person,color,created_at,updated_at) VALUES (?,?,?,?,?,?)").bind(teamId, row.club_name, null, "#ec4899", timestamp, timestamp).run();
          const existingInvite: any = await transaction.prepare("SELECT id,code FROM invites WHERE team_id=? AND lower(recipient_email)=lower(?) AND used=0 ORDER BY created_at DESC LIMIT 1").bind(teamId, row.email).first();
          const inviteId = existingInvite?.id || uuid(), code = existingInvite?.code || secureToken(10);
          await transaction.prepare("UPDATE invites SET expires_at=NULL WHERE id=? AND used=0").bind(inviteId).run();
          if (!existingInvite) {
            const expires = null;
            await transaction.prepare("INSERT INTO invites (id,code,team_id,recipient_email,used,expires_at,created_at) VALUES (?,?,?,?,?,?,?)").bind(inviteId, code, teamId, row.email, 0, expires, timestamp).run();
          }
          return { teamId, inviteId, code };
        });
      } catch (error) {
        await db().prepare("UPDATE preregistrations SET decision_email_claimed_at=NULL,portal_invitation_claimed_at=NULL WHERE id=? AND decision_email_claimed_at=? AND portal_invitation_claimed_at=?").bind(row.id, claimedAt, claimedAt).run();
        throw error;
      }
      const paymentDates = await configuredFinanceDueDates();
      const sent = await sendAppEmail(
        req,
        row.email,
        "Your team has been selected — PCF BATTLE",
        (origin) => teamInviteEmail(origin, inviteData.code, row.club_name, paymentDates),
        { operation: "preregistration_selection_invitation", registrationId: row.id },
      );
      if (!sent) {
        await db().prepare("UPDATE preregistrations SET decision_email_claimed_at=NULL,portal_invitation_claimed_at=NULL WHERE id=? AND decision_email_claimed_at=? AND portal_invitation_claimed_at=?").bind(row.id, claimedAt, claimedAt).run();
        return out({ error: "Email could not be sent. Check the email service configuration." }, 502);
      }
      const sentAt = now();
      await db().prepare("UPDATE preregistrations SET selected=1,waiting_list=0,selection_email_sent_at=?,portal_invitation_sent_at=?,decision_email_claimed_at=NULL,portal_invitation_claimed_at=NULL WHERE id=? AND decision_email_claimed_at=? AND portal_invitation_claimed_at=?").bind(sentAt, sentAt, row.id, claimedAt, claimedAt).run();
      await log(u, "SEND_SELECTION_AND_PORTAL_INVITE", "preregistration", row.id, { teamId: inviteData.teamId, inviteId: inviteData.inviteId });
      return out({ ok: true, emailSent: true, inviteSent: true, inviteId: inviteData.inviteId, teamId: inviteData.teamId });
    }
    if (parts[0] === "preregistrations" && parts[2] === "waiting-list" && parts[1]) {
      if (!permit(u, ["ADMIN"])) return out({ error: "Forbidden" }, 403);
      await ensurePreregistrationSchema();
      const row: any = await db().prepare("SELECT * FROM preregistrations WHERE id=?").bind(parts[1]).first();
      if (!row) return out({ error: "Registration not found" }, 404);
      if (row.selected || row.selection_email_sent_at) return out({ error: "This team has already been selected" }, 409);
      if (row.waiting_list) return out({ error: "The waiting-list email has already been sent" }, 409);
      const claimedAt = now(), staleClaim = new Date(Date.now() - 10 * 60 * 1000).toISOString();
      const claim = await db().prepare("UPDATE preregistrations SET decision_email_claimed_at=? WHERE id=? AND selected=0 AND selection_email_sent_at IS NULL AND waiting_list=0 AND (decision_email_claimed_at IS NULL OR decision_email_claimed_at<?)").bind(claimedAt, row.id, staleClaim).run();
      if (!claim.meta.changes) return out({ error: "Another registration update is already being sent" }, 409);
      const sent = await sendAppEmail(req, row.email, "Update on your PCF BATTLE registration", (origin) => registrationEmail(origin, row.club_name, true));
      if (!sent) {
        await db().prepare("UPDATE preregistrations SET decision_email_claimed_at=NULL WHERE id=? AND decision_email_claimed_at=?").bind(row.id, claimedAt).run();
        return out({ error: "Email could not be sent. Check the email service configuration." }, 502);
      }
      await db().prepare("UPDATE preregistrations SET waiting_list=1,decision_email_claimed_at=NULL WHERE id=? AND decision_email_claimed_at=?").bind(row.id, claimedAt).run();
      await log(u, "SEND_NON_SELECTION_EMAIL", "preregistration", row.id);
      return out({ ok: true, emailSent: true });
    }
    if (parts[0] === "preregistrations" && parts[2] === "invite" && parts[1]) {
      if (!permit(u, ["ADMIN"])) return out({ error: "Forbidden" }, 403);
      await ensurePreregistrationSchema();
      const row: any = await db().prepare("SELECT * FROM preregistrations WHERE id=?").bind(parts[1]).first();
      if (!row || !(row.selected || row.selection_email_sent_at)) return out({ error: "Select this team before creating an invite" }, 409);
      if (row.portal_invitation_sent_at) return out({ error: "The portal invitation has already been sent" }, 409);
      const claimedAt = now(), staleClaim = new Date(Date.now() - 10 * 60 * 1000).toISOString();
      const claim = await db().prepare("UPDATE preregistrations SET portal_invitation_claimed_at=? WHERE id=? AND portal_invitation_sent_at IS NULL AND (portal_invitation_claimed_at IS NULL OR portal_invitation_claimed_at<?)").bind(claimedAt, row.id, staleClaim).run();
      if (!claim.meta.changes) return out({ error: "Another portal invitation is already being sent" }, 409);
      let inviteData: { teamId: string; inviteId: string; code: string };
      try {
        inviteData = await db().transaction(async (transaction) => {
          const team: any = await transaction.prepare("SELECT id FROM teams WHERE lower(name)=lower(?) ORDER BY created_at,id LIMIT 1").bind(row.club_name).first();
          const teamId = team?.id || uuid(), timestamp = now();
          if (!team) await transaction.prepare("INSERT INTO teams (id,name,contact_person,color,created_at,updated_at) VALUES (?,?,?,?,?,?)").bind(teamId, row.club_name, null, "#ec4899", timestamp, timestamp).run();
          const existingInvite: any = await transaction.prepare("SELECT id,code FROM invites WHERE team_id=? AND lower(recipient_email)=lower(?) AND used=0 ORDER BY created_at DESC LIMIT 1").bind(teamId, row.email).first();
          const inviteId = existingInvite?.id || uuid(), code = existingInvite?.code || secureToken(10);
          await transaction.prepare("UPDATE invites SET expires_at=NULL WHERE id=? AND used=0").bind(inviteId).run();
          if (!existingInvite) {
            const expires = null;
            await transaction.prepare("INSERT INTO invites (id,code,team_id,recipient_email,used,expires_at,created_at) VALUES (?,?,?,?,?,?,?)").bind(inviteId, code, teamId, row.email, 0, expires, timestamp).run();
          }
          return { teamId, inviteId, code };
        });
      } catch (error) {
        await db().prepare("UPDATE preregistrations SET portal_invitation_claimed_at=NULL WHERE id=? AND portal_invitation_claimed_at=?").bind(row.id, claimedAt).run();
        throw error;
      }
      const paymentDates = await configuredFinanceDueDates();
      const emailSent = await sendAppEmail(
        req,
        row.email,
        "Your team has been selected — PCF BATTLE",
        (origin) => teamInviteEmail(origin, inviteData.code, row.club_name, paymentDates),
      );
      if (!emailSent) {
        await db().prepare("UPDATE preregistrations SET portal_invitation_claimed_at=NULL WHERE id=? AND portal_invitation_claimed_at=?").bind(row.id, claimedAt).run();
        return out({ error: "Email could not be sent. Check the email service configuration." }, 502);
      }
      await db().prepare("UPDATE preregistrations SET portal_invitation_sent_at=?,portal_invitation_claimed_at=NULL,selected=1 WHERE id=? AND portal_invitation_claimed_at=?").bind(now(), row.id, claimedAt).run();
      await log(u, "SEND_PORTAL_INVITE", "preregistration", row.id, { teamId: inviteData.teamId, inviteId: inviteData.inviteId });
      return out({ ok: true, emailSent: true, inviteId: inviteData.inviteId, teamId: inviteData.teamId });
    }
    if (path === "auth/mfa/setup") {
      await ensureSecuritySchema();
      if (await isRateLimited("admin-mfa-setup", req, 10, 60 * 60 * 1000)) return out({ error: "Too many MFA setup attempts. Try again later." }, 429);
      const claims = await readSignedClaims(String(body.setupToken || ""), "admin-mfa-setup");
      if (!claims) return out({ error: "Your setup session expired. Sign in again." }, 401);
      const admin: any = await db().prepare("SELECT id,email,updated_at,mfa_enabled,mfa_pending_secret FROM users WHERE id=? AND role='ADMIN' AND active=1").bind(claims.id).first();
      if (!admin || admin.updated_at !== claims.sv || Number(admin.mfa_enabled) === 1) return out({ error: "MFA setup is no longer available. Sign in again." }, 409);
      let encryptedSecret = String(admin.mfa_pending_secret || "");
      if (!encryptedSecret) {
        const secret = encodeBase32(crypto.getRandomValues(new Uint8Array(20)));
        encryptedSecret = await encryptTotpSecret(secret);
        await db().prepare("UPDATE users SET mfa_pending_secret=? WHERE id=? AND updated_at=? AND mfa_enabled=0 AND mfa_pending_secret IS NULL").bind(encryptedSecret, admin.id, claims.sv).run();
        const refreshed: any = await db().prepare("SELECT mfa_pending_secret FROM users WHERE id=? AND mfa_enabled=0").bind(admin.id).first();
        encryptedSecret = String(refreshed?.mfa_pending_secret || "");
      }
      if (!encryptedSecret) return out({ error: "Could not start MFA setup. Please try again." }, 409);
      const secret = await decryptTotpSecret(encryptedSecret);
      const label = encodeURIComponent(`PCF BATTLE:${admin.email}`), issuer = encodeURIComponent("PCF BATTLE");
      return out({ secret, otpauthUrl: `otpauth://totp/${label}?secret=${secret}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30` });
    }
    if (path === "auth/mfa/enable") {
      await ensureSecuritySchema();
      if (await isRateLimited("admin-mfa-enable", req, 8, 60 * 60 * 1000)) return out({ error: "Too many MFA setup attempts. Try again later." }, 429);
      const claims = await readSignedClaims(String(body.setupToken || ""), "admin-mfa-setup");
      if (!claims) return out({ error: "Your setup session expired. Sign in again." }, 401);
      const admin: any = await db().prepare("SELECT id,email,name,team_id,role,updated_at,mfa_enabled,mfa_pending_secret FROM users WHERE id=? AND role='ADMIN' AND active=1").bind(claims.id).first();
      if (!admin || admin.updated_at !== claims.sv || Number(admin.mfa_enabled) === 1 || !admin.mfa_pending_secret) return out({ error: "MFA setup is no longer available. Sign in again." }, 409);
      const secret = await decryptTotpSecret(String(admin.mfa_pending_secret));
      const counter = await totpCounterForCode(secret, String(body.code || "").trim());
      if (counter === null) return out({ error: "That code is not valid. Check your authenticator and try again." }, 422);
      const recoveryCodes = createRecoveryCodes(), recoveryHashes = await Promise.all(recoveryCodes.map((code) => sha(normalizeRecoveryCode(code))));
      const updatedAt = now();
      const changed = await db().prepare("UPDATE users SET mfa_secret=mfa_pending_secret,mfa_pending_secret=NULL,mfa_enabled=1,mfa_last_counter=?,mfa_recovery_codes=?,updated_at=? WHERE id=? AND updated_at=? AND mfa_enabled=0 AND mfa_pending_secret=?")
        .bind(counter, JSON.stringify(recoveryHashes), updatedAt, admin.id, claims.sv, admin.mfa_pending_secret).run();
      if (!changed.meta.changes) return out({ error: "MFA setup was already completed. Sign in again." }, 409);
      await log({ id: admin.id, role: "ADMIN" } as SessionUser, "ENABLE_ADMIN_MFA", "user", admin.id);
      admin.updated_at = updatedAt;
      return issueSession(req, admin, updatedAt, true, { recoveryCodes });
    }
    if (path === "auth/mfa/verify") {
      await ensureSecuritySchema();
      if (await isRateLimited("admin-mfa-verify", req, 10, 15 * 60 * 1000)) return out({ error: "Too many verification attempts. Try again in 15 minutes." }, 429);
      const claims = await readSignedClaims(String(body.challenge || ""), "admin-mfa-challenge");
      if (!claims) return out({ error: "Your verification session expired. Sign in again." }, 401);
      if (await isRateLimited(`admin-mfa-verify-${claims.id}`, req, 6, 15 * 60 * 1000)) return out({ error: "Too many verification attempts. Try again in 15 minutes." }, 429);
      const admin: any = await db().prepare("SELECT id,email,name,team_id,role,updated_at,mfa_enabled,mfa_secret,mfa_last_counter,mfa_recovery_codes FROM users WHERE id=? AND role='ADMIN' AND active=1").bind(claims.id).first();
      if (!admin || admin.updated_at !== claims.sv || Number(admin.mfa_enabled) !== 1 || !admin.mfa_secret) return out({ error: "Your verification session is no longer valid. Sign in again." }, 401);
      const code = String(body.code || "").trim(), lastCounter = Number(admin.mfa_last_counter ?? -1);
      const updatedAt = now();
      let changed: any;
      const secret = /^\d{6}$/.test(code) ? await decryptTotpSecret(String(admin.mfa_secret)) : "";
      const counter = secret ? await totpCounterForCode(secret, code, lastCounter) : null;
      if (counter !== null) {
        changed = await db().prepare("UPDATE users SET mfa_last_counter=?,updated_at=? WHERE id=? AND updated_at=? AND COALESCE(mfa_last_counter,-1)=? AND mfa_enabled=1")
          .bind(counter, updatedAt, admin.id, claims.sv, lastCounter).run();
      } else {
        let recoveryHashes: string[] = [];
        try { const parsed = JSON.parse(String(admin.mfa_recovery_codes || "[]")); recoveryHashes = Array.isArray(parsed) ? parsed.filter((hash: unknown) => typeof hash === "string") : []; } catch {}
        const recoveryHash = await sha(normalizeRecoveryCode(code));
        const recoveryIndex = recoveryHashes.findIndex((hash) => constantTimeHexEqual(String(hash), recoveryHash));
        if (recoveryIndex < 0) return out({ error: "That code is not valid. Check it and try again." }, 401);
        // A recovery code is one-use and triggers fresh enrollment. This also lets
        // administrators recover safely after the session-signing key is rotated.
        changed = await db().prepare("UPDATE users SET mfa_enabled=0,mfa_secret=NULL,mfa_pending_secret=NULL,mfa_last_counter=NULL,mfa_recovery_codes=NULL,updated_at=? WHERE id=? AND updated_at=? AND mfa_recovery_codes=? AND mfa_enabled=1")
          .bind(updatedAt, admin.id, claims.sv, admin.mfa_recovery_codes).run();
        if (!changed.meta.changes) return out({ error: "That code has already been used. Try signing in again." }, 409);
        await log({ id: admin.id, role: "ADMIN" } as SessionUser, "RECOVER_ADMIN_MFA", "user", admin.id);
        const setupToken = await createSignedToken({ purpose: "admin-mfa-setup", id: admin.id, sv: updatedAt, exp: Date.now() + 10 * 60 * 1000, nonce: crypto.randomUUID() });
        return out({ mfa_setup_required: true, setupToken });
      }
      if (!changed?.meta?.changes) return out({ error: "That code has already been used. Try the next code." }, 409);
      await log({ id: admin.id, role: "ADMIN" } as SessionUser, "VERIFY_ADMIN_MFA", "user", admin.id);
      admin.updated_at = updatedAt;
      return issueSession(req, admin, updatedAt, true);
    }
    if (path === "auth/login") {
      const email = String(body.email || "").trim().toLowerCase(),
        password = String(body.password || "");
      await ensureSecuritySchema();
      if (await isRateLimited("login-ip", req, 10, 15 * 60 * 1000))
        return out({ error: "Too many login attempts. Try again in 15 minutes." }, 429);
      if (email.length > 254 || password.length > 256)
        return out({ error: "Invalid email or password" }, 401);
      const identifier = await sha(`${email}|${clientAddress(req)}`),
        attempt: any = await db()
          .prepare("SELECT attempts,locked_until FROM login_attempts WHERE identifier=?")
          .bind(identifier)
          .first();
      if (attempt?.locked_until && new Date(attempt.locked_until).getTime() > Date.now())
        return out({ error: "Too many login attempts. Try again in 15 minutes." }, 429);
      const row = await db()
        .prepare("SELECT * FROM users WHERE lower(email)=? AND active=1")
        .bind(email)
        .first<any>();
      const passwordValid = row ? await verifyPassword(password, String(row.password || "")) : false;
      if (!passwordValid && (!row || !String(row.password || "").startsWith(CURRENT_PBKDF2_PREFIX)))
        await verifyPassword(password, DUMMY_PASSWORD_HASH);
      if (
        !row ||
        !passwordValid
      ) {
        const timestamp = now(), lockedUntil = new Date(Date.now() + 15 * 60 * 1000).toISOString();
        await db()
          .prepare("INSERT INTO login_attempts (identifier,attempts,locked_until,updated_at) VALUES (?,1,NULL,?) ON CONFLICT(identifier) DO UPDATE SET attempts=CASE WHEN login_attempts.locked_until IS NOT NULL THEN 1 ELSE login_attempts.attempts+1 END,locked_until=CASE WHEN login_attempts.locked_until IS NOT NULL AND login_attempts.locked_until>? THEN login_attempts.locked_until WHEN (CASE WHEN login_attempts.locked_until IS NOT NULL THEN 1 ELSE login_attempts.attempts+1 END)>=5 THEN ? ELSE NULL END,updated_at=?")
          .bind(identifier, timestamp, timestamp, lockedUntil, timestamp)
          .run();
        return out({ error: "Invalid email or password" }, 401);
      }
      await db().prepare("DELETE FROM login_attempts WHERE identifier=?").bind(identifier).run();
      let sessionVersion = row.updated_at;
      if (!String(row.password).startsWith(CURRENT_PBKDF2_PREFIX)) {
        sessionVersion = now();
        await db()
          .prepare("UPDATE users SET password=?,updated_at=? WHERE id=?")
          .bind(await hashPassword(String(body.password)), sessionVersion, row.id)
          .run();
      }
      if (String(row.role).toUpperCase() === "ADMIN") {
        if (Number(row.mfa_enabled) === 1) {
          if (!row.mfa_secret) return out({ error: "Administrator MFA needs recovery. Contact another administrator." }, 503);
          const challenge = await createSignedToken({ purpose: "admin-mfa-challenge", id: row.id, sv: sessionVersion, exp: Date.now() + 5 * 60 * 1000, nonce: crypto.randomUUID() });
          return out({ mfa_required: true, challenge });
        }
        const setupToken = await createSignedToken({ purpose: "admin-mfa-setup", id: row.id, sv: sessionVersion, exp: Date.now() + 10 * 60 * 1000, nonce: crypto.randomUUID() });
        return out({ mfa_setup_required: true, setupToken });
      }
      return issueSession(req, row, sessionVersion);
    }
    if (path === "uploads") {
      if (!permit(u, ["ADMIN", "TEAM", "REFEREE"])) return out({ error: u ? "Forbidden" : "Unauthorized" }, u ? 403 : 401);
      const formResult = await readBoundedFormData(req);
      if (!formResult.ok) return out({ error: formResult.error }, formResult.status);
      const file = formResult.value.get("file");
      if (!(file instanceof File) || !file.size)
        return out({ error: "Choose a file to upload" }, 422);
      if (file.size > MAX_UPLOAD_FILE_BYTES)
        return out({ error: "File must be 4 MB or smaller" }, 413);
      if (!(file.type.startsWith("image/") || file.type === "application/pdf") || !(await hasAllowedFileSignature(file)))
        return out({ error: "Only valid images and PDF files are supported" }, 415);
      const clean = file.name.replace(/[^a-zA-Z0-9._-]/g, "-").slice(-80),
        key = `${u.id}-${uuid()}-${clean}`;
      const blobConfigured = Boolean(
        process.env.BLOB_READ_WRITE_TOKEN ||
          process.env.BLOB_STORE_ID ||
          process.env.VERCEL_OIDC_TOKEN,
      );
      if (!blobConfigured) return out({ error: "File storage is not available" }, 503);
      await writeBlob(key, file.stream(), file.type, u.id);
      return out(
        {
          url: `/api/files/${key}`,
          name: file.name,
          type: file.type,
          size: file.size,
        },
        201,
      );
    }
    if (path === "auth/logout") {
      const res = out({ ok: true });
      res.cookies.delete("phb_token");
      return res;
    }
    if (path === "auth/change-password") {
      if (!u) return out({ error: "Unauthorized" }, 401);
      if (await isRateLimited("password-change", req, 10, 15 * 60 * 1000)) return out({ error: "Too many password change attempts. Try again later." }, 429);
      if (
        !body.currentPassword ||
        !body.newPassword ||
        String(body.newPassword).length < 8 ||
        String(body.newPassword).length > 256
      )
        return out(
          {
            error:
              "A current password and a new password between 8 and 256 characters are required",
          },
          422,
        );
      const row: any = await db()
        .prepare("SELECT password FROM users WHERE id=?")
        .bind(u.id)
        .first();
      if (
        !row ||
        !(await verifyPassword(String(body.currentPassword), row.password))
      )
        return out({ error: "Current password is incorrect" }, 403);
      await db()
        .prepare("UPDATE users SET password=?,updated_at=? WHERE id=?")
        .bind(await hashPassword(String(body.newPassword)), now(), u.id)
        .run();
      await log(u, "CHANGE_PASSWORD", "user", u.id);
      return out({ ok: true });
    }
    if (path === "seed") {
      if (!permit(u, ["ADMIN"])) return out({ error: "Forbidden" }, 403);
      if (body.force) {
        const password = String(body.password || ""), admin: any = await db().prepare("SELECT password FROM users WHERE id=? AND role='ADMIN' AND active=1").bind(u.id).first();
        if (!password || !admin || !(await verifyPassword(password, String(admin.password || "")))) return out({ error: "Admin password is incorrect" }, 403);
      }
      return out(await seed(Boolean(body.force), u.id));
    }
    if (path === "scoreboard-settings") {
      if (!permit(u, ["ADMIN", "SCOREBOARD"])) return out({ error: "Forbidden" }, 403);
      const tournament: any = await db().prepare("SELECT id FROM tournaments WHERE active=1 LIMIT 1").first();
      if (!tournament) return out({ error: "No active tournament" }, 404);
      const matchDuration = Math.min(60, Math.max(1, Number(body.match_duration_minutes || 30))),
        halftimeDuration = Math.min(30, Math.max(1, Number(body.halftime_duration_minutes || 5))),
        logoScale = Math.min(120, Math.max(60, Number(body.scoreboard_logo_scale || 100))),
        color = (value: any, fallback: string) => /^#[0-9a-f]{6}$/i.test(String(value || "")) ? String(value) : fallback;
      await db().prepare("UPDATE tournaments SET match_duration_minutes=?,halftime_duration_minutes=?,scoreboard_background=?,scoreboard_accent=?,scoreboard_logo_scale=?,scoreboard_show_sponsors=?,updated_at=? WHERE id=?")
        .bind(matchDuration, halftimeDuration, color(body.scoreboard_background, "#100d12"), color(body.scoreboard_accent, "#f72585"), logoScale, body.scoreboard_show_sponsors ? 1 : 0, now(), tournament.id).run();
      await log(u, "UPDATE_SCOREBOARD_SETTINGS", "tournament", tournament.id, {
        match_duration_minutes: matchDuration,
        halftime_duration_minutes: halftimeDuration,
        scoreboard_background: color(body.scoreboard_background, "#100d12"),
        scoreboard_accent: color(body.scoreboard_accent, "#f72585"),
        scoreboard_logo_scale: logoScale,
        scoreboard_show_sponsors: Boolean(body.scoreboard_show_sponsors),
      });
      return out({ ok: true });
    }
    if (path === "scoreboard-mode") {
      if (!permit(u, ["ADMIN", "SCOREBOARD"])) return out({ error: "Forbidden" }, 403);
      const matchId = String(body.match_id || ""),
        mode = String(body.mode || "");
      if (!matchId || !["scoreboard", "sponsors", "black"].includes(mode))
        return out({ error: "Choose a valid screen mode" }, 422);
      const result = await db().prepare("UPDATE matches SET scoreboard_mode=?,version=version+1,updated_at=? WHERE id=?")
        .bind(mode, now(), matchId).run();
      if (!result.meta.changes) return out({ error: "Match not found" }, 404);
      await log(u, "UPDATE_SCOREBOARD_MODE", "match", matchId, { mode });
      return out({ ok: true, mode });
    }
    if (/^tournaments\/[^/]+\/activate$/.test(path)) {
      if (!permit(u, ["ADMIN"])) return out({ error: "Forbidden" }, 403);
      const tournamentId = parts[1],
        tournament: any = await db()
          .prepare("SELECT id FROM tournaments WHERE id=?")
          .bind(tournamentId)
          .first();
      if (!tournament) return out({ error: "Tournament edition not found" }, 404);
      const timestamp = now();
      await db().batch([
        db().prepare("UPDATE tournaments SET active=0,updated_at=? WHERE active=1").bind(timestamp),
        db().prepare("UPDATE tournaments SET active=1,updated_at=? WHERE id=?").bind(timestamp, tournamentId),
      ]);
      await log(u, "ACTIVATE", "tournament", tournamentId);
      return out({ ok: true });
    }
    if (path === "goal-events") {
      const matchId = String(body.match_id || ""),
        teamId = String(body.team_id || ""),
        playerId = String(body.player_id || "");
      if (!(await mayControlMatch(u)))
        return out({ error: "Forbidden" }, 403);
      const match: any = await db()
        .prepare("SELECT * FROM matches WHERE id=?")
        .bind(matchId)
        .first();
      if (match?.confirmed) return out({ error: "This match is confirmed and locked" }, 423);
      if (!match || ![match.home_team_id, match.away_team_id].includes(teamId))
        return out({ error: "Team is not playing in this match" }, 422);
      const player: any = await db()
        .prepare(
          "SELECT id,name,team_id,role FROM delegation_members WHERE id=?",
        )
        .bind(playerId)
        .first();
      if (!player || player.team_id !== teamId || player.role !== "PLAYER")
        return out({ error: "Choose a player from the scoring team" }, 422);
      const id = uuid(),
        scoreColumn =
          teamId === match.home_team_id ? "home_score" : "away_score",
        ts = now();
      await db().batch([
        db()
          .prepare(
            "INSERT INTO goal_events (id,match_id,team_id,player_id,period,clock,created_by,created_at) VALUES (?,?,?,?,?,?,?,?)",
          )
          .bind(
            id,
            matchId,
            teamId,
            playerId,
            body.period || match.period || null,
            body.clock || match.clock || null,
            u.id,
            ts,
          ),
        db()
          .prepare(
            `UPDATE matches SET ${scoreColumn}=${scoreColumn}+1,version=version+1,updated_at=? WHERE id=?`,
          )
          .bind(ts, matchId),
      ]);
      await log(u, "GOAL", "match", matchId, {
        goalEventId: id,
        teamId,
        playerId,
        playerName: player.name,
      });
      return out({ id, player_name: player.name }, 201);
    }
    if (path === "match-events") {
      const matchId = String(body.match_id || ""),
        type = String(body.type || "").toUpperCase();
      if (!(await mayControlMatch(u))) return out({ error: "Forbidden" }, 403);
      const locked: any = await db().prepare("SELECT confirmed FROM matches WHERE id=?").bind(matchId).first();
      if (locked?.confirmed) return out({ error: "This match is confirmed and locked" }, 423);
      if (!["CARD", "PENALTY", "NOTE"].includes(type)) return out({ error: "Choose card, penalty or note" }, 422);
      const id = uuid();
      await db().prepare("INSERT INTO match_events (id,match_id,team_id,player_id,type,period,clock,details,created_by,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
        .bind(id, matchId, body.team_id || null, body.player_id || null, type, body.period || null, body.clock || null, String(body.details || "").trim() || null, u.id, now()).run();
      await log(u, `MATCH_${type}`, "match", matchId, { eventId: id, teamId: body.team_id, playerId: body.player_id });
      return out({ id }, 201);
    }
    if (path === "chat") {
      const question = String(body.message || "").trim().slice(0, 500);
      if (!question) return out({ error: "Enter a question" }, 422);
      await ensureScheduleSchema();
      const t: any = await db().prepare("SELECT * FROM tournaments WHERE active=1 LIMIT 1").first() || {};
      const tournamentId = String(t.id || "");
      if (!tournamentId) return out({ answer: "Tournament information is not available yet. Please contact hello@pcfbattle.be." });
      const [teams, matches, schedule] = await Promise.all([
        db().prepare("SELECT id,name,group_id FROM teams ORDER BY name").all().then((result: any) => result.results as any[]),
        db().prepare("SELECT m.id,m.home_team_id,m.away_team_id,m.home_score,m.away_score,m.status,m.confirmed,m.match_date,m.start_time,m.group_id,COALESCE(si.match_date,m.match_date) scheduled_date,COALESCE(si.start_time,m.start_time) scheduled_time,home.name home_name,away.name away_name FROM matches m LEFT JOIN teams home ON home.id=m.home_team_id LEFT JOIN teams away ON away.id=m.away_team_id LEFT JOIN schedule_items si ON si.match_id=m.id AND si.active=1 WHERE m.tournament_id=? ORDER BY COALESCE(si.match_date,m.match_date),COALESCE(si.start_time,m.start_time),m.id").bind(tournamentId).all().then((result: any) => result.results as any[]),
        db().prepare("SELECT id,item_type,match_id,label,match_date,start_time,duration_minutes,court FROM schedule_items WHERE tournament_id=? AND active=1 ORDER BY sort_order,match_date,start_time,id").bind(tournamentId).all().then((result: any) => result.results as any[]),
      ]);
      const withSchedule = matches.map((match) => ({ ...match, match_date: match.scheduled_date, start_time: match.scheduled_time }));
      const groupA = calculateGroupStandings(teams, withSchedule, "A");
      const groupB = calculateGroupStandings(teams, withSchedule, "B");
      const wantsScorers = /top scorer|top goalscorer|most goals|scorer|goalscorer|doelpuntenmaker|topschutter/i.test(question);
      const wantsPlayers = /player|roster|squad|speler|spelers|selectie|who plays|who is on/i.test(question);
      const wantsClassification = /classification|classified|class points|classificatie/i.test(question);
      const wantsMvp = /mvp|most valuable|voting|vote|stemmen|stemming/i.test(question);
      if (wantsScorers || wantsPlayers) await ensureConsentSchema();
      const scorers: any[] = wantsScorers
        ? (await db().prepare("SELECT dm.name player_name,t.name team_name,COUNT(ge.id) goals FROM goal_events ge JOIN delegation_members dm ON dm.id=ge.player_id JOIN teams t ON t.id=ge.team_id JOIN matches m ON m.id=ge.match_id WHERE m.tournament_id=? AND m.status IN ('live','finished') AND dm.privacy_consent=1 GROUP BY dm.id,dm.name,t.id,t.name ORDER BY goals DESC,dm.name ASC LIMIT 10").bind(tournamentId).all()).results as any[]
        : [];
      const players: any[] = wantsPlayers
        ? (await db().prepare("SELECT dm.name,dm.number,dm.team_id,t.name team_name FROM delegation_members dm JOIN teams t ON t.id=dm.team_id WHERE dm.member_type='PLAYER' AND dm.privacy_consent=1 ORDER BY t.name,dm.number,dm.name LIMIT 100").all()).results as any[]
        : [];
      const ownClassifications: any[] = wantsClassification && u?.role === "TEAM" && u.teamId
        ? (await db().prepare("SELECT name,player_role,classification_points FROM delegation_members WHERE team_id=? AND member_type='PLAYER' ORDER BY number,name").bind(String(u.teamId)).all()).results as any[]
        : [];
      let mvpEnabled: boolean | null = null;
      if (wantsMvp) {
        await ensureMvpSchema();
        const mvp: any = await db().prepare("SELECT enabled FROM mvp_settings WHERE tournament_id=?").bind(tournamentId).first();
        mvpEnabled = mvp ? Number(mvp.enabled) === 1 : null;
      }
      const language = body.language === "nl" ? "nl" : "en";
      return out({ answer: answerTournamentQuestion(question, {
        tournament: t,
        teams,
        matches: withSchedule,
        schedule,
        groups: { A: groupA, B: groupB },
        knowledge: parseAiKnowledge(t.chatbot_knowledge),
        scorers,
        players,
        ownClassifications,
        mvpEnabled,
        faqs: getPublicFaq(t, teams.length, language),
        language,
        ownTeamId: u?.role === "TEAM" ? String(u.teamId || "") : null,
      }) });
    }
    if (path === "messages") {
      if (!u) return out({ error: "Unauthorized" }, 401);
      await ensureMessagesSchema();
      const recipient: any = await db()
        .prepare("SELECT id,email,name,role,active FROM users WHERE id=?")
        .bind(body.recipient_user_id)
        .first();
      if (!recipient?.active) return out({ error: "Recipient not found" }, 404);
      if (u.role === "ADMIN" && !["TEAM", "REFEREE"].includes(recipient.role))
        return out({ error: "Admin can message teams and referees" }, 403);
      if (u.role !== "ADMIN" && recipient.role !== "ADMIN")
        return out(
          { error: "Teams and referees can only message the organization" },
          403,
        );
      const subject = String(body.subject || "Chat message").trim(),
        message = String(body.body || "").trim(),
        replyToMessageId = body.reply_to_message_id ? String(body.reply_to_message_id) : null;
      if (replyToMessageId) {
        const original: any = await db().prepare("SELECT id,sender_user_id,recipient_user_id FROM messages WHERE id=?").bind(replyToMessageId).first();
        if (!original || ![original.sender_user_id, original.recipient_user_id].includes(u.id) || ![original.sender_user_id, original.recipient_user_id].includes(recipient.id)) return out({ error: "Reply target not found" }, 422);
      }
      if (!message) return out({ error: "Message text is required" }, 422);
      const id = uuid();
      await db()
        .prepare(
          "INSERT INTO messages (id,sender_user_id,recipient_user_id,subject,body,reply_to_message_id,read_at,deleted_by_sender,deleted_by_recipient,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
        )
        .bind(id, u.id, recipient.id, subject, message, replyToMessageId, null, 0, 0, now())
        .run();
      const safe = (s: string) =>
        s.replace(
          /[&<>\"]/g,
          (c) =>
            ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '\"': "&quot;" })[c] ||
            c,
        );
      const emailSent = await sendEmail(
        recipient.email,
        `PCF BATTLE: ${subject}`,
        `<div style="font-family:Arial,sans-serif;padding:28px;line-height:1.55"><h1 style="color:#ec4899">PCF BATTLE</h1><p><strong>New message from ${safe(u.name || "A team member")}</strong></p><h2>${safe(subject)}</h2><p>${safe(message).replace(/\n/g, "<br>")}</p><p style="color:#666">Sign in to PCF BATTLE to reply.</p></div>`,
      );
      await log(u, "SEND", "message", id, {
        recipient: recipient.id,
        emailSent,
      });
      return out({ id, emailSent }, 201);
    }
    if (path === "contacts") {
      if (!permit(u, ["ADMIN"])) return out({ error: "Forbidden" }, 403);
      await ensureContactsSchema();
      const name = String(body.name || "").trim(),
        phone = String(body.phone || "").trim();
      const whatsapp = String(body.whatsapp || "").trim(),
        email = String(body.email || "").trim();
      if (!name || (!phone && !whatsapp && !email))
        return out({ error: "Name and at least one contact method are required" }, 422);
      const id = uuid();
      await db()
        .prepare("INSERT INTO organization_contacts (id,name,role,email,phone,whatsapp,emergency,sort_order,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
        .bind(
          id,
          name,
          body.role || null,
          email || null,
          phone || "",
          whatsapp || null,
          body.emergency ? 1 : 0,
          Number(body.sort_order || 0),
          now(),
          now(),
        )
        .run();
      await log(u, "CREATE", "organization_contact", id, { fields: Object.keys(body).sort() });
      return out({ id, ...body }, 201);
    }
    if (path === "rooms/assign") {
      if (!permit(u, ["ADMIN", "TEAM"]))
        return out({ error: "Forbidden" }, 403);
      const member = await db()
        .prepare("SELECT team_id,role,member_type FROM delegation_members WHERE id=?")
        .bind(body.memberId)
        .first<any>();
      if (!member || member.role === "REFEREE" || member.member_type === "REFEREE")
        return out({ error: "Member not found" }, 404);
      if (u.role === "TEAM" && member.team_id !== u.teamId)
        return out({ error: "You can only assign your own delegation" }, 403);
      if (!body.roomId) {
        await db().prepare("DELETE FROM room_assignments WHERE member_id=?").bind(body.memberId).run();
        await syncRoomFinancials(String(member.team_id), u);
        await log(u, "UNASSIGN_ROOM", "room", body.memberId, { memberId: body.memberId });
        return out({ ok: true, roomId: null });
      }
      const room = await db()
          .prepare("SELECT * FROM rooms WHERE id=?")
          .bind(body.roomId)
          .first<any>(),
        existing = await db()
          .prepare("SELECT room_id FROM room_assignments WHERE member_id=?")
          .bind(body.memberId)
          .first<any>(),
        count =
          (
            await db()
              .prepare(
                "SELECT COUNT(*) c FROM room_assignments ra JOIN delegation_members dm ON dm.id=ra.member_id WHERE ra.room_id=? AND COALESCE(dm.role,'')!='REFEREE' AND COALESCE(dm.member_type,'')!='REFEREE'",
              )
              .bind(body.roomId)
              .first<any>()
          )?.c || 0;
      if (
        !room ||
        room.locked ||
        (room.team_id && room.team_id !== member.team_id) ||
        (count >= room.capacity && existing?.room_id !== body.roomId)
      )
        return out(
          {
            error: "Room is not allocated to this team, is locked, or is full",
          },
          409,
        );
      if (!room.team_id)
        await db()
          .prepare("UPDATE rooms SET team_id=?,updated_at=? WHERE id=?")
          .bind(member.team_id, now(), room.id)
          .run();
      await db()
        .prepare(
          "INSERT INTO room_assignments VALUES (?,?,?,?,?) ON CONFLICT(member_id) DO UPDATE SET room_id=excluded.room_id,updated_at=excluded.updated_at",
        )
        .bind(uuid(), body.roomId, body.memberId, now(), now())
        .run();
      await syncRoomFinancials(String(member.team_id), u);
      await log(u, "ASSIGN_ROOM", "room", body.roomId, { roomId: body.roomId, memberId: body.memberId });
      return out({ ok: true });
    }
    if (/^payments\/[^/]+\/remind$/.test(path)) {
      if (!permit(u, ["ADMIN"])) return out({ error: "Forbidden" }, 403);
      const payment: any = await db()
        .prepare(
          "SELECT p.*,t.name team_name FROM payments p LEFT JOIN teams t ON t.id=p.team_id WHERE p.id=?",
        )
        .bind(parts[1])
        .first();
      const recipient: any = payment?.team_id
        ? await db()
            .prepare(
              "SELECT email FROM users WHERE team_id=? AND role='TEAM' LIMIT 1",
            )
            .bind(payment.team_id)
            .first()
        : null;
      const emailSent = await sendEmail(
        recipient?.email,
        "PCF BATTLE payment reminder",
        `<div style="font-family:Arial;padding:28px"><h1 style="color:#ec4899">PCF BATTLE</h1><p>This is a reminder that ${payment?.description || "your tournament payment"} of €${payment?.amount || 0} is still marked ${payment?.status || "pending"}.</p></div>`,
      );
      await db()
        .prepare(
          "UPDATE payments SET last_reminder_at=?,updated_at=? WHERE id=?",
        )
        .bind(now(), now(), parts[1])
        .run();
      await log(u, "SEND_REMINDER", "payment", parts[1], { emailSent });
      return out({
        ok: true,
        emailSent,
        message: emailSent
          ? "Reminder email sent"
          : "Reminder recorded; email service is not configured",
      });
    }
    if (path === "invites/verify") {
      const code = String(body.code || "").trim().toUpperCase();
      if (!/^[A-Z0-9]{12,64}$/.test(code)) return out({ error: "Invalid or expired invite" }, 404);
      if (await isRateLimited("invite-verify", req, 30, 15 * 60 * 1000)) return out({ error: "Too many invite checks. Try again later." }, 429);
      const invite = await db()
        .prepare(
          "SELECT i.*,t.name team_name FROM invites i LEFT JOIN teams t ON t.id=i.team_id WHERE i.code=? AND i.used=0",
        )
        .bind(code)
        .first();
      return invite
        ? out({ valid: true, team_id: invite.team_id, team_name: invite.team_name, recipient_email: invite.recipient_email, expires_at: null })
        : out({ error: "Invalid or expired invite" }, 404);
    }
    if (path === "invites/redeem") {
      const code = String(body.code || "").trim().toUpperCase();
      if (!/^[A-Z0-9]{12,64}$/.test(code)) return out({ error: "Invalid or expired invite" }, 404);
      if (await isRateLimited("invite-redeem", req, 10, 15 * 60 * 1000)) return out({ error: "Too many invite attempts. Try again later." }, 429);
      const email = String(body.email || "").trim().toLowerCase();
      const name = String(body.name || "").trim();
      const password = String(body.password || "");
      if (!email || !password || !name)
        return out({ error: "Name, email and password are required" }, 422);
      if (email.length > 254 || !/^\S+@\S+\.\S+$/.test(email))
        return out({ error: "Enter a valid email address" }, 422);
      if (name.length > 120) return out({ error: "Name must be 120 characters or fewer" }, 422);
      if (password.length < 8 || password.length > 256)
        return out({ error: "Choose a password of at least 8 characters" }, 422);
      const passwordHash = await hashPassword(password);
      await ensureTeamPreparationSchema();
      try {
        const result = await db().transaction(async (transaction) => {
          const invite: any = await transaction.prepare("SELECT i.*,t.id valid_team FROM invites i JOIN teams t ON t.id=i.team_id WHERE i.code=? AND i.used=0").bind(code).first();
          if (!invite) return { status: "invalid" as const };
          if (String(invite.recipient_email || "").trim().toLowerCase() !== email)
            return { status: "recipient_mismatch" as const };
          const existing: any = await transaction.prepare("SELECT id,team_id,role FROM users WHERE lower(email)=?").bind(email).first();
          if (existing && (existing.role !== "TEAM" || existing.team_id !== invite.team_id))
            return { status: "account_conflict" as const };
          const claimed = await transaction.prepare("UPDATE invites SET used=1 WHERE id=? AND used=0").bind(invite.id).run();
          if (!claimed.meta.changes) return { status: "invalid" as const };
          const timestamp = now();
          if (existing) {
            await transaction.prepare("UPDATE users SET password=?,name=?,active=1,updated_at=? WHERE id=? AND role='TEAM' AND team_id=?").bind(passwordHash, name, timestamp, existing.id, invite.team_id).run();
          } else {
            await transaction.prepare("INSERT INTO users (id,email,password,role,name,team_id,country,photo,active,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)").bind(uuid(), email, passwordHash, "TEAM", name, invite.team_id, null, null, 1, timestamp, timestamp).run();
          }
          await transaction.prepare("UPDATE teams SET contact_person=COALESCE(NULLIF(contact_person,''),?),portal_setup_completed=0,updated_at=? WHERE id=?").bind(name, timestamp, invite.team_id).run();
          return { status: existing ? "existing" as const : "created" as const };
        });
        if (result.status === "invalid") return out({ error: "Invalid, expired or already used invite" }, 404);
        if (result.status === "recipient_mismatch") return out({ error: "This invitation was sent to a different email address" }, 403);
        if (result.status === "account_conflict") return out({ error: "This email already belongs to another account. Sign in or ask the organization to invite the correct account." }, 409);
        return out({ ok: true, existingAccount: result.status === "existing" });
      } catch (error) {
        if (/unique|constraint/i.test(String(error instanceof Error ? error.message : error)))
          return out({ error: "An account already exists with this email address" }, 409);
        throw error;
      }
    }
    if (/^invites\/[^/]+\/resend$/.test(path)) {
      if (!permit(u, ["ADMIN"])) return out({ error: "Forbidden" }, 403);
      const invite: any = await db()
        .prepare("SELECT * FROM invites WHERE id=?")
        .bind(parts[1])
        .first();
      if (invite && !invite.used) await db().prepare("UPDATE invites SET expires_at=NULL WHERE id=?").bind(invite.id).run();
      const emailSent = invite ? await sendAppEmail(req, invite.recipient_email, "Your invitation to Powerchair Floorball Battle", (origin) => teamInviteEmail(origin, invite.code)) : false;
      await log(u, "RESEND", "invite", parts[1], { emailSent });
      return out({
        ok: true,
        emailSent,
        message: emailSent
          ? "Invite email sent"
          : "Invite resend recorded; email service is not configured",
      });
    }
    if (path === "groups/generate-schedule") {
      if (!permit(u, ["ADMIN"])) return out({ error: "Forbidden" }, 403);
      const tournament: any = await db().prepare("SELECT * FROM tournaments WHERE active=1 LIMIT 1").first();
      const groupRows: any[] = tournament ? (await db().prepare("SELECT * FROM groups WHERE tournament_id=? ORDER BY name").bind(tournament.id).all()).results as any[] : [];
      if (!tournament || !groupRows.length) return out({ error: "Create groups and assign teams first" }, 422);
      const dates = Array.isArray(body.dates) && body.dates.length ? body.dates : [tournament.start_date || now().slice(0, 10)];
      const gameMinutes = Math.max(1, Number(body.game_minutes || tournament.match_duration_minutes || 30));
      const pauseMinutes = Math.max(0, Number(body.pause_minutes ?? 10));
      const startMinutes = timeToMinutes(body.start_time || "09:00");
      const endMinutes = Math.max(startMinutes + gameMinutes, timeToMinutes(body.end_time || "18:00"));
      const times: string[] = [];
      for (let minute = startMinutes; minute + gameMinutes <= endMinutes; minute += gameMinutes + pauseMinutes) times.push(`${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`);
      if (!times.length) return out({ error: "The playing window is shorter than one game" }, 422);
      const courts = ["Court 1"];
      const slots = times.map((time: string) => ({ date: dates[0], time }));
      const firstDay = dates[0];
      await db().batch([
        db().prepare("UPDATE matches SET match_date=?,updated_at=? WHERE tournament_id=? AND status='scheduled' AND confirmed=0 AND upper(replace(group_id,'group-','')) IN ('A','B')").bind(firstDay, now(), tournament.id),
        db().prepare("UPDATE schedule_items SET match_date=?,updated_at=? WHERE tournament_id=? AND active=1 AND match_id IN (SELECT id FROM matches WHERE tournament_id=? AND status='scheduled' AND confirmed=0 AND upper(replace(group_id,'group-','')) IN ('A','B'))").bind(firstDay, now(), tournament.id, tournament.id),
      ]);
      const existing: any[] = (await db().prepare("SELECT * FROM matches WHERE tournament_id=?").bind(tournament.id).all()).results as any[];
      for (const match of existing) if (match.home_team_id && match.home_team_id === match.away_team_id && match.status === "scheduled" && !match.confirmed) {
        await db().prepare("DELETE FROM schedule_items WHERE match_id=?").bind(match.id).run();
        await db().prepare("DELETE FROM matches WHERE id=? AND tournament_id=?").bind(match.id, tournament.id).run();
      }
      const validExisting = existing.filter((match) => match.home_team_id !== match.away_team_id && !(match.status === "scheduled" && !match.confirmed && match.home_team_id === match.away_team_id));
      const created: string[] = [];
      const occupied = new Set<string>();
      const teamReady = new Map<string, number>();
      const minimumRest = Math.max(0, Number(tournament.schedule_min_rest_minutes ?? 10));
      validExisting.forEach((match) => {
        if (match.match_date && match.start_time && match.court) occupied.add(`${match.match_date}|${match.start_time}|${match.court}`);
        if (match.match_date && match.start_time) {
          const ready = timeToMinutes(match.start_time) + gameMinutes + minimumRest;
          for (const team of [match.home_team_id, match.away_team_id].filter(Boolean)) teamReady.set(`${match.match_date}|${team}`, Math.max(teamReady.get(`${match.match_date}|${team}`) || 0, ready));
        }
      });
      const allTeams: any[] = (await db().prepare("SELECT id,group_id FROM teams").all()).results as any[];
      const plans = groupRows.map((group) => {
        const groupName = String(group.name).replace(/^group-/i, "").toUpperCase();
        const saved = parseJson(group.team_ids, []).filter(Boolean);
        const assigned = allTeams.filter((team) => String(team.group_id || "").replace(/^group-/i, "").toUpperCase() === groupName).map((team) => team.id);
        const ids = [...new Set([...assigned, ...saved])].filter(Boolean);
        return { group, rounds: makeRoundRobin(ids) };
      });
      let slotIndex = 0;
      for (let roundIndex = 0; roundIndex < Math.max(...plans.map((plan) => plan.rounds.length)); roundIndex++) {
        let lastUsedSlot = slotIndex;
        for (let groupIndex = 0; groupIndex < plans.length; groupIndex++) {
          const plan = plans[groupIndex], group = plan.group, round = plan.rounds[roundIndex] || [];
          for (let gameIndex = 0; gameIndex < round.length; gameIndex++) {
            const game = round[gameIndex], pair = [game.home, game.away].sort().join("|");
            if (validExisting.some((match) => match.group_id === group.name && [match.home_team_id, match.away_team_id].sort().join("|") === pair)) continue;
            let candidate = slotIndex, courtIndex = -1;
            while (candidate < slots.length) {
              const slot = slots[candidate];
              const readyAt = Math.max(teamReady.get(`${slot.date}|${game.home}`) || 0, teamReady.get(`${slot.date}|${game.away}`) || 0);
              if (timeToMinutes(slot.time) < readyAt) { candidate++; continue; }
              courtIndex = courts.findIndex((court: string) => !occupied.has(`${slots[candidate].date}|${slots[candidate].time}|${court}`));
              if (courtIndex >= 0) break;
              candidate++;
            }
            if (!slots[candidate]) return out({ error: "Not enough playing slots and courts for all group matches", created: created.length }, 422);
              const slot = slots[candidate], court = courts[courtIndex], id = uuid();
            occupied.add(`${slot.date}|${slot.time}|${court}`);
            const readyAt = timeToMinutes(slot.time) + gameMinutes + minimumRest;
            teamReady.set(`${slot.date}|${game.home}`, readyAt);
            teamReady.set(`${slot.date}|${game.away}`, readyAt);
            await db().prepare("INSERT INTO matches (id,tournament_id,home_team_id,away_team_id,home_score,away_score,status,confirmed,court,match_date,start_time,referee_ids,group_id,period,clock,clock_running,scoreboard_mode,version,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(id,tournament.id,game.home,game.away,0,0,"scheduled",0,court,slot.date,slot.time,"[]",group.name,"1st half",`${Math.max(1, Math.ceil(gameMinutes / 2))}:00`,0,"scoreboard",1,now(),now()).run();
            const order: any = await db().prepare("SELECT COALESCE(MAX(sort_order),-1) value FROM schedule_items WHERE tournament_id=?").bind(tournament.id).first();
            await db().prepare("INSERT INTO schedule_items (id,tournament_id,item_type,match_id,match_date,start_time,duration_minutes,court,sort_order,active,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)").bind(uuid(),tournament.id,"match",id,slot.date,slot.time,gameMinutes,court,Number(order?.value||-1)+1,1,now(),now()).run();
            created.push(id);
            lastUsedSlot = Math.max(lastUsedSlot, candidate);
          }
        }
        // Mix every group into the same round, then leave one full slot for rest.
        slotIndex = lastUsedSlot + 2;
      }
      await log(u, "GENERATE", "group_schedule", tournament.id, { created: created.length });
      return out({ ok: true, created: created.length }, 201);
    }
    if (path === "knockout/generate") {
      if (!permit(u, ["ADMIN"])) return out({ error: "Forbidden" }, 403);
      const tournament: any = await db().prepare("SELECT * FROM tournaments WHERE active=1 LIMIT 1").first();
      if (!tournament) return out({ error: "No active tournament" }, 409);
      const groupA = await groupStandingsFor(tournament.id, "A"), groupB = await groupStandingsFor(tournament.id, "B");
      const confirmedGroupMatches: any[] = (await list("matches", "WHERE tournament_id=? AND upper(replace(group_id,'group-','')) IN ('A','B') AND status='finished' AND confirmed=1", [tournament.id])) as any[];
      const complete = groupA.length === 4 && groupB.length === 4 && confirmedGroupMatches.length === 12 && [...groupA, ...groupB].every((team) => team.played === 3);
      const label = (group: any[], position: number, name: string) => complete ? group[position - 1]?.name || `${position}th Group ${name}` : `${position}th Group ${name}`;
      const data = {
          ready: complete,
          message: complete ? "Final group positions assigned" : "Complete and confirm every group match to assign teams",
          championship: [
            { key: "KO:sf1", a: label(groupA, 1, "A"), b: label(groupB, 2, "B"), dependencies: [{ type: "GROUP_POSITION", group: "A", position: 1 }, { type: "GROUP_POSITION", group: "B", position: 2 }] },
            { key: "KO:sf2", a: label(groupB, 1, "B"), b: label(groupA, 2, "A"), dependencies: [{ type: "GROUP_POSITION", group: "B", position: 1 }, { type: "GROUP_POSITION", group: "A", position: 2 }] },
          ],
          consolation: [
            { key: "KO:5a", a: label(groupA, 3, "A"), b: label(groupB, 4, "B"), dependencies: [{ type: "GROUP_POSITION", group: "A", position: 3 }, { type: "GROUP_POSITION", group: "B", position: 4 }] },
            { key: "KO:5b", a: label(groupB, 3, "B"), b: label(groupA, 4, "A"), dependencies: [{ type: "GROUP_POSITION", group: "B", position: 3 }, { type: "GROUP_POSITION", group: "A", position: 4 }] },
          ],
          finals: [
            { key: "KO:7th", title: "7th / 8th place final", a: "Loser Intermediate 1", b: "Loser Intermediate 2", dependencies: [{ type: "MATCH_LOSER", match: "KO:5a" }, { type: "MATCH_LOSER", match: "KO:5b" }] },
            { key: "KO:5th", title: "5th / 6th place final", a: "Winner Intermediate 1", b: "Winner Intermediate 2", dependencies: [{ type: "MATCH_WINNER", match: "KO:5a" }, { type: "MATCH_WINNER", match: "KO:5b" }] },
            { key: "KO:3rd", title: "3rd / 4th place final", a: "Loser Semi-Final 1", b: "Loser Semi-Final 2", dependencies: [{ type: "MATCH_LOSER", match: "KO:sf1" }, { type: "MATCH_LOSER", match: "KO:sf2" }] },
            { key: "KO:final", title: "Grand final · 1st / 2nd place", a: "Winner Semi-Final 1", b: "Winner Semi-Final 2", dependencies: [{ type: "MATCH_WINNER", match: "KO:sf1" }, { type: "MATCH_WINNER", match: "KO:sf2" }] },
          ],
        },
        bid = uuid();
      {
        const existingKeys = new Set(((await db().prepare("SELECT group_id FROM matches WHERE tournament_id=? AND group_id LIKE 'KO:%'").bind(tournament.id).all()).results as any[]).map((row) => row.group_id));
        const date = body.match_date || tournament.end_date || tournament.start_date || now().slice(0, 10);
        const times = Array.isArray(body.times) && body.times.length ? body.times : ["09:00", "10:00", "11:00", "12:00", "13:00", "14:00", "15:00", "16:30"];
        const initial: [string, string, string][] = [["KO:5a", groupA[2]?.id || "source:3rd-group-a", groupB[3]?.id || "source:4th-group-b"], ["KO:5b", groupB[2]?.id || "source:3rd-group-b", groupA[3]?.id || "source:4th-group-a"], ["KO:sf1", groupA[0]?.id || "source:1st-group-a", groupB[1]?.id || "source:2nd-group-b"], ["KO:sf2", groupB[0]?.id || "source:1st-group-b", groupA[1]?.id || "source:2nd-group-a"]];
        const dependent: [string, string, string][] = [["KO:7th", "placeholder:KO:7th:home", "placeholder:KO:7th:away"], ["KO:5th", "placeholder:KO:5th:home", "placeholder:KO:5th:away"], ["KO:3rd", "placeholder:KO:3rd:home", "placeholder:KO:3rd:away"], ["KO:final", "placeholder:KO:final:home", "placeholder:KO:final:away"]];
        for (const [index, [key, home, away]] of [...initial, ...dependent].entries()) if (!existingKeys.has(key)) { const matchId = uuid(); await db().prepare("INSERT INTO matches (id,tournament_id,home_team_id,away_team_id,home_score,away_score,status,confirmed,court,match_date,start_time,referee_ids,group_id,period,clock,clock_running,scoreboard_mode,version,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").bind(matchId,tournament.id,home,away,0,0,"scheduled",0,"Court 1",date,times[index] || times[times.length - 1],"[]",key,"1st half",`${tournament.match_duration_minutes || 20}:00`,0,"scoreboard",1,now(),now()).run(); const max: any = await db().prepare("SELECT COALESCE(MAX(sort_order),-1) value FROM schedule_items WHERE tournament_id=?").bind(tournament.id).first(); await db().prepare("INSERT INTO schedule_items (id,tournament_id,item_type,match_id,match_date,start_time,duration_minutes,court,sort_order,active,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)").bind(uuid(),tournament.id,"match",matchId,date,times[index] || times[times.length - 1],Number(tournament.match_duration_minutes || 20),"Court 1",Number(max?.value || -1)+1,1,now(),now()).run(); }
      }
      await db().prepare("UPDATE brackets SET active=0 WHERE active=1").run();
      await db()
        .prepare("INSERT INTO brackets (id,active,mode,data,created_at,updated_at) VALUES (?,?,?,?,?,?)")
        .bind(bid, 1, body.mode || "groups", JSON.stringify(data), now(), now())
        .run();
      await resolveBracketProgression(tournament.id);
      await log(u, "GENERATE", "bracket", bid);
      return out({ id: bid, data }, 201);
    }
    const table = mapName(parts[0]);
    if (
      !resources[table] ||
      !permit(u, table === "delegation_members" ? ["ADMIN", "TEAM"] : ["ADMIN"])
    )
      return out({ error: "Forbidden" }, 403);
    if (table === "delegation_members") await ensureConsentSchema();
    if (table === "teams") await ensureMediaSchema();
    if (table === "teams" || table === "delegation_members") await ensureTeamPreparationSchema();
    if (table === "rooms" || table === "tournaments" || table === "teams") await ensureScheduleSchema();
    if (table === "delegation_members") {
      if (u.role === "TEAM") {
        body.team_id = u.teamId;
        if (!(await teamCanEditDelegation(String(u.teamId))))
          return out({ error: "The Final Delegation List is locked. Contact PCF BATTLE to request an exceptional change." }, 409);
      }
      body.unassigned_assistant = body.unassigned_assistant ? 1 : 0;
      if (body.unassigned_assistant) { body.member_type = "ASSISTANT"; body.role = "ASSISTANT"; body.name = "Unassigned Assistant"; }
      body.member_type = String(body.member_type || body.role || "STAFF").toUpperCase();
      body.role = body.member_type;
      body.name = String(body.name || "").trim();
      body.dob = String(body.dob || "").trim() || null;
      body.player_role = body.player_role ? String(body.player_role).toUpperCase() : null;
      body.staff_role = body.staff_role ? String(body.staff_role).toUpperCase() : null;
      body.classification_points = body.classification_points === "" || body.classification_points === undefined ? null : Number(body.classification_points);
      if (u.role === "TEAM" && body.photo && !isOwnedUploadReference(body.photo, u.id))
        return out({ error: "Upload a new photo before assigning it to a delegation member" }, 403);
      if (!["PLAYER", "COACH", "STAFF", "TEAM_MANAGER", "ASSISTANT"].includes(body.member_type)) return out({ error: "Choose a valid delegation role" }, 422);
      if (!body.team_id) return out({ error: "Choose a team" }, 422);
      if (!body.unassigned_assistant && (!body.name || body.name.length > 120 || !body.dob || !isValidDateOnly(body.dob))) return out({ error: "Enter the member's name and date of birth" }, 422);
      if (body.member_type === "PLAYER" && !["KEEPER", "T_STICK", "HANDSTICK"].includes(body.player_role)) return out({ error: "Players require a valid playing role" }, 422);
      if (["COACH", "STAFF", "TEAM_MANAGER", "ASSISTANT"].includes(body.member_type)) { body.player_role = null; body.classification_points = null; body.staff_role = body.member_type; body.custom_staff_role = null; }
    }
    if (
      table === "matches" &&
      (!Array.isArray(body.referee_ids) || body.referee_ids.length !== 2)
    )
      return out({ error: "Exactly two referees required" }, 422);
    if (table === "matches") {
      if (body.home_team_id && body.away_team_id && body.home_team_id === body.away_team_id)
        return out({ error: "A team cannot play against itself" }, 422);
      const conflict = await db()
        .prepare(
          "SELECT id FROM matches WHERE COALESCE(match_date,'')=COALESCE(?,'') AND start_time=? AND id!=? AND (referee_ids LIKE ? OR referee_ids LIKE ?)",
        )
        .bind(
          body.match_date || null,
          body.start_time || "",
          "",
          `%${body.referee_ids?.[0] || ""}%`,
          `%${body.referee_ids?.[1] || ""}%`,
        )
        .first();
      if (conflict)
        return out(
          {
            error:
              "A referee is already assigned to another match at this time",
          },
          409,
        );
    }
    if (table === "matches") body.court = "Court 1";
    if (table === "invites") {
      const recipientEmail = String(body.recipient_email || "").trim().toLowerCase();
      if (recipientEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientEmail))
        return out({ error: "Enter a valid invite email address" }, 422);
      const team = await db().prepare("SELECT id FROM teams WHERE id=?").bind(String(body.team_id || "")).first();
      if (!team) return out({ error: "Choose an existing team for this invite" }, 422);
      body.recipient_email = recipientEmail;
      body.code = String(body.code || secureToken(10)).trim().toUpperCase();
      if (!/^[A-Z0-9]{12,64}$/.test(body.code)) return out({ error: "Invite code must contain 12 to 64 letters or numbers" }, 422);
      body.expires_at = null;
    }
    if (table === "users") {
      const email = String(body.email || "").trim().toLowerCase();
      const name = String(body.name || "").trim();
      const role = String(body.role || "TEAM").toUpperCase();
      if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !name || name.length > 120)
        return out({ error: "Name and a valid email are required" }, 422);
      if (!["ADMIN", "TEAM", "REFEREE", "SCOREBOARD"].includes(role))
        return out({ error: "Invalid user role" }, 422);
      const existing: any = await db()
        .prepare("SELECT id FROM users WHERE lower(email)=? LIMIT 1")
        .bind(email)
        .first();
      if (existing) return out({ error: "An account already exists with this email address" }, 409);
      if (!body.password || String(body.password).length < 8 || String(body.password).length > 256)
        return out({ error: "Choose a password of at least 8 characters" }, 422);
      body.email = email;
      body.name = name;
      body.role = role;
      body.password = await hashPassword(String(body.password));
    }
    if (table === "teams" && (!body.login_password || String(body.login_password).length < 8 || String(body.login_password).length > 256))
      return out({ error: "Choose a temporary password of at least 8 characters" }, 422);
    if (table === "teams") {
      const contactEmail = String(body.contact_email || "").trim().toLowerCase();
      const expectedDelegation = Number(body.expected_delegation_size);
      const teamName = String(body.name || "").trim();
      if (teamName.length < 2 || teamName.length > 120) return out({ error: "Team name must be between 2 and 120 characters" }, 422);
      if (contactEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)) return out({ error: "A valid contact email address is required" }, 422);
      if (!Number.isInteger(expectedDelegation) || expectedDelegation < 1 || expectedDelegation > 16) return out({ error: "Expected delegation size must be a whole number between 1 and 16" }, 422);
      body.logo = String(body.logo || "").trim();
      if (!body.logo || body.logo.length > 2048) return out({ error: "A team logo is required" }, 422);
      body.contact_email = contactEmail;
      const loginEmail = String(body.login_email || `team-${uuid().slice(0, 8)}@phb.app`).toLowerCase().trim();
      if (loginEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(loginEmail)) return out({ error: "A valid login email address is required" }, 422);
      const existingUser: any = await db().prepare("SELECT id FROM users WHERE lower(email)=lower(?) LIMIT 1").bind(loginEmail).first();
      if (existingUser) return out({ error: "A user with this login email already exists" }, 409);
      body.login_email = loginEmail;
    }
    if (table === "matches" && !body.tournament_id) {
      const active: any = await db().prepare("SELECT id FROM tournaments WHERE active=1 LIMIT 1").first();
      if (!active?.id) return out({ error: "Create or activate a tournament first" }, 409);
      body.tournament_id = active.id;
    }
    if (table === "groups" && !body.tournament_id) {
      const active: any = await db().prepare("SELECT id FROM tournaments WHERE active=1 LIMIT 1").first();
      if (!active?.id) return out({ error: "Create or activate a tournament first" }, 409);
      body.tournament_id = active.id;
    }
    const rid = uuid(),
      cols = resources[table].filter((k) => body[k] !== undefined),
      vals = cols.map((k) =>
        ["team_ids", "referee_ids", "data"].includes(k)
          ? JSON.stringify(body[k])
          : body[k],
      ),
      hasUpdated = table !== "invites",
      insertSql = `INSERT INTO ${table} (id,${cols.join(",")},created_at${hasUpdated ? ",updated_at" : ""}) VALUES (?,${cols.map(() => "?").join(",")},?${hasUpdated ? ",?" : ""})`,
      insertedAt = now(),
      insertValues = [rid, ...vals, insertedAt, ...(hasUpdated ? [insertedAt] : [])];
    if (table === "teams") {
      await ensureTeamPreparationSchema();
      const email = String(
        body.login_email || `team-${rid.slice(0, 8)}@phb.app`,
      ).toLowerCase();
      const passwordHash = await hashPassword(String(body.login_password));
      const expected = Math.min(16, Math.max(0, Number(body.expected_delegation_size || 0)));
      const requiredRooms = Math.ceil(expected / 2);
      await db().transaction(async (transaction) => {
        await transaction.prepare(insertSql).bind(...insertValues).run();
        await transaction.prepare("UPDATE teams SET portal_setup_completed=0 WHERE id=?").bind(rid).run();
        await transaction.prepare("INSERT INTO users (id,email,password,role,name,team_id,country,photo,active,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)").bind(uuid(), email, passwordHash, "TEAM", body.name || "Team manager", rid, null, null, 1, insertedAt, insertedAt).run();
        for (let index = 0; index < requiredRooms; index++) {
          await transaction.prepare("INSERT INTO rooms (id,number,capacity,locked,team_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?)").bind(uuid(), "", 2, 0, rid, insertedAt, insertedAt).run();
        }
      });
    } else if (table === "delegation_members") {
      const admitted = await db().transaction(async (transaction) => {
        if (u.role === "TEAM") {
          const currentTeam: any = await transaction.prepare("SELECT delegation_status,delegation_exception_open FROM teams WHERE id=?").bind(String(body.team_id || "")).first();
          if (!currentTeam || currentTeam.delegation_status !== "Draft" || (brusselsDate() > FINAL_DELEGATION_DEADLINE && Number(currentTeam.delegation_exception_open || 0) !== 1)) return "locked";
        }
        if (!Number(body.unassigned_assistant || 0)) {
          const duplicate: any = await transaction.prepare("SELECT id FROM delegation_members WHERE team_id=? AND lower(trim(name))=lower(?) AND COALESCE(dob,'')=? AND COALESCE(unassigned_assistant,0)=0 AND COALESCE(role,'')!='REFEREE' AND COALESCE(member_type,'')!='REFEREE' LIMIT 1").bind(String(body.team_id || ""), body.name, String(body.dob || "")).first();
          if (duplicate) return "duplicate";
        }
        const total: any = await transaction.prepare("SELECT COUNT(*) count FROM delegation_members WHERE team_id=? AND COALESCE(role,'')!='REFEREE' AND COALESCE(member_type,'')!='REFEREE'").bind(String(body.team_id || "")).first();
        const players: any = await transaction.prepare("SELECT COUNT(*) count FROM delegation_members WHERE team_id=? AND (role='PLAYER' OR member_type='PLAYER')").bind(String(body.team_id || "")).first();
        if (Number(total?.count || 0) >= 16 || ((body.role === "PLAYER" || body.member_type === "PLAYER") && Number(players?.count || 0) >= 8)) return "limit";
        await transaction.prepare(insertSql).bind(...insertValues).run();
        return "ok";
      });
      if (admitted !== "ok") return out({ error: admitted === "duplicate" ? "This person is already in the delegation" : admitted === "locked" ? "The Final Delegation List is locked" : "Delegation limit reached" }, 409);
    } else if (table === "users" && body.role === "TEAM" && body.team_id) {
      await ensureTeamPreparationSchema();
      await db().transaction(async (transaction) => {
        await transaction.prepare(insertSql).bind(...insertValues).run();
        await transaction.prepare("UPDATE teams SET portal_setup_completed=0 WHERE id=?").bind(String(body.team_id)).run();
      });
    } else {
      await db().prepare(insertSql).bind(...insertValues).run();
    }
    if (table === "delegation_members" && u.role === "ADMIN" && await delegationState(String(body.team_id || "")) === "Confirmed")
      await syncConfirmedBalanceInvoice(String(body.team_id || ""), u);
    let emailSent = false;
    if (table === "invites" && body.recipient_email) {
      emailSent = await sendAppEmail(req, String(body.recipient_email), "Your invitation to Powerchair Floorball Battle", (origin) => teamInviteEmail(origin, String(body.code || "")));
    }
    const auditBody = {
      changedFields: cols.filter((field) => !["password", "login_password", "code"].includes(field)).sort(),
      ...(table === "users" ? { role: body.role } : {}),
      ...(table === "delegation_members" ? { teamId: body.team_id, memberType: body.member_type } : {}),
      ...(table === "invites" ? { teamId: body.team_id } : {}),
    };
    await log(u, "CREATE", table, rid, auditBody);
    const responseBody = table === "users" || table === "teams" ? { ...body, password: undefined, login_password: undefined } : body;
    return out({ id: rid, ...responseBody, emailSent }, 201);
  } catch (error: unknown) {
    const requestId = logServerError(req, error);
    return new NextResponse(JSON.stringify({ error: "We could not complete that change. Please try again." , requestId }), {
      status: 500,
      headers: { ...securityHeaders, "Content-Type": "application/json", "X-Request-ID": requestId },
    });
  }
}

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ path?: string[] }> },
) {
  if (!acceptsMutation(req)) return out({ error: "Cross-site request blocked" }, 403);
  const parts = (await params).path || [],
    path = parts.join("/"),
    table = mapName(parts[0]),
    rid = parts[1],
    contentLength = Number(req.headers.get("content-length") || 0);
  if (contentLength > MAX_JSON_BODY_BYTES) return out({ error: "Request body is too large" }, 413);
  const bodyResult = await readJsonObject(req);
  if (!bodyResult.ok) return out({ error: bodyResult.error }, bodyResult.status);
  const body: any = bodyResult.value,
    u = (await session(req)) as SessionUser;
  try {
    if (path === "schedule/reorder") {
    if (!permit(u, ["ADMIN"])) return out({ error: "Forbidden" }, 403);
    await ensureScheduleSchema();
    const tournament: any = await db().prepare("SELECT id FROM tournaments WHERE active=1 LIMIT 1").first();
    if (!tournament || !Array.isArray(body.items)) return out({ error: "Invalid schedule" }, 422);
    const conflicts = await validateScheduleItems(tournament.id, body.items);
    if (conflicts.length) return out({ error: "Schedule conflicts must be resolved before saving", conflicts }, 409);
    const stamp = now(), statements = body.items.flatMap((item: any, index: number) => {
      if (!item?.id) return [];
      const result = [db().prepare("UPDATE schedule_items SET sort_order=?,match_date=?,start_time=?,duration_minutes=?,court=?,updated_at=? WHERE id=? AND tournament_id=?").bind(index,item.match_date || null,item.start_time || null,Number(item.duration_minutes || 15),"Court 1",stamp,item.id,tournament.id)];
      if (item.match_id) result.push(db().prepare("UPDATE matches SET match_date=?,start_time=?,court=?,updated_at=? WHERE id=? AND tournament_id=?").bind(item.match_date || null,item.start_time || null,"Court 1",stamp,item.match_id,tournament.id));
      return result;
    });
    if (statements.length) await db().batch(statements);
    return out({ ok: true, conflicts: [] });
  }
  if (parts[0] === "messages" && rid) {
    if (!u) return out({ error: "Unauthorized" }, 401);
    const existing: any = await db().prepare("SELECT * FROM messages WHERE id=? AND (sender_user_id=? OR recipient_user_id=?)").bind(rid, u.id, u.id).first();
    if (!existing) return out({ error: "Message not found" }, 404);
    if (typeof body.body === "string") {
      if (existing.sender_user_id !== u.id) return out({ error: "You can only edit your own messages" }, 403);
      const message = body.body.trim();
      if (!message) return out({ error: "Message text is required" }, 422);
      await db().prepare("UPDATE messages SET body=? WHERE id=? AND sender_user_id=?").bind(message, rid, u.id).run();
      return out({ ok: true, edited: true });
    }
    const result = await db()
      .prepare(
        "UPDATE messages SET read_at=? WHERE id=? AND recipient_user_id=?",
      )
      .bind(now(), rid, u.id)
      .run();
    return result.meta.changes
      ? out({ ok: true })
      : out({ error: "Message not found" }, 404);
  }
  if (parts[0] === "contacts" && rid) {
    if (!permit(u, ["ADMIN"])) return out({ error: "Forbidden" }, 403);
    await ensureContactsSchema();
    const fields = [
      "name",
      "role",
      "email",
      "phone",
      "whatsapp",
      "emergency",
      "sort_order",
    ].filter((k) => body[k] !== undefined);
    if (!fields.length) return out({ error: "No changes supplied" }, 422);
    const vals = fields.map((k) =>
      k === "emergency"
        ? body[k]
          ? 1
          : 0
        : k === "sort_order"
          ? Number(body[k])
          : k === "phone"
            ? String(body[k] || "").trim()
            : String(body[k] || "").trim() || null,
    );
    await db()
      .prepare(
        `UPDATE organization_contacts SET ${fields.map((k) => `${k}=?`).join(",")},updated_at=? WHERE id=?`,
      )
      .bind(...vals, now(), rid)
      .run();
    await log(u, "UPDATE", "organization_contact", rid, { fields: fields.sort() });
    return out({ ok: true });
  }
  if (!rid || !resources[table] || !u) return out({ error: "Forbidden" }, 403);
  let originalMemberTeamId: string | null = null;
  let previousMemberPhoto: string | null = null;
  let originalMemberRow: any = null;
  let originalTeamRow: any = null;
  if (u.role === "TEAM") {
    if (table === "teams" && rid !== u.teamId)
      return out({ error: "Forbidden" }, 403);
    if (table === "teams") {
      const teamEditableFields = new Set([
        "name", "contact_person", "logo", "phone", "phone_country_code", "address",
        "address_street", "address_number", "address_postal_code", "address_city",
        "address_country", "website", "expected_delegation_size", "emergency_contact_name",
        "emergency_contact_phone", "invoice_requested", "billing_address", "billing_name",
        "vat_number", "billing_postal_code", "billing_city", "billing_country", "contact_email", "whatsapp",
      ]);
      const restrictedFields = Object.keys(body).filter((field) => resources.teams.includes(field) && !teamEditableFields.has(field));
      if (restrictedFields.length) return out({ error: "Your team account cannot change assignment or administrator-managed fields." }, 403);
    }
    if (table === "delegation_members") {
      const member = await db()
        .prepare("SELECT team_id,photo FROM delegation_members WHERE id=?")
        .bind(rid)
        .first<any>();
      if (member?.team_id !== u.teamId) return out({ error: "Forbidden" }, 403);
      originalMemberTeamId = String(member.team_id);
      previousMemberPhoto = String(member.photo || "") || null;
      if (body.team_id !== undefined && String(body.team_id) !== originalMemberTeamId)
        return out({ error: "You cannot move a delegation member to another team" }, 403);
    } else if (table !== "teams") return out({ error: "Forbidden" }, 403);
  } else if (u.role === "REFEREE") {
    if (table !== "matches") return out({ error: "Forbidden" }, 403);
    const match = await db()
      .prepare("SELECT referee_ids FROM matches WHERE id=?")
      .bind(rid)
      .first<any>();
    if (!JSON.parse(match?.referee_ids || "[]").includes(u.id))
      return out({ error: "Not assigned to this match" }, 403);
  } else if (u.role === "SCOREBOARD") {
    if (table !== "matches") return out({ error: "Forbidden" }, 403);
  } else if (u.role !== "ADMIN") return out({ error: "Forbidden" }, 403);
  if (table === "teams") await ensureMediaSchema();
  if (table === "delegation_members") await ensureConsentSchema();
  if (table === "teams" || table === "delegation_members") await ensureTeamPreparationSchema();
  if (table === "tournaments" || table === "rooms" || table === "teams") await ensureScheduleSchema();
  if (table === "teams") {
    originalTeamRow = await db().prepare("SELECT * FROM teams WHERE id=?").bind(rid).first();
    if (!originalTeamRow) return out({ error: "Team not found" }, 404);
  }
  if (table === "teams" && u.role === "TEAM" && body.expected_delegation_size !== undefined &&
      Number(body.expected_delegation_size) !== Number(originalTeamRow?.expected_delegation_size) &&
      !(await teamCanEditDelegation(rid)))
    return out({ error: "The Final Delegation List is locked. Contact PCF BATTLE to request an exceptional change." }, 409);
  if (table === "matches") {
    const locked: any = await db().prepare("SELECT confirmed FROM matches WHERE id=?").bind(rid).first();
    if (locked?.confirmed) return out({ error: "This match is confirmed and locked" }, 423);
    const current: any = await db().prepare("SELECT home_team_id,away_team_id FROM matches WHERE id=?").bind(rid).first();
    if ((body.home_team_id || current?.home_team_id) && (body.away_team_id || current?.away_team_id) && (body.home_team_id || current?.home_team_id) === (body.away_team_id || current?.away_team_id)) return out({ error: "A team cannot play against itself" }, 422);
  }
  if (table === "delegation_members" && !originalMemberRow) {
    const member: any = await db().prepare("SELECT * FROM delegation_members WHERE id=?").bind(rid).first();
    if (!member) return out({ error: "Delegation member not found" }, 404);
    originalMemberRow = member;
    originalMemberTeamId = String(member.team_id);
    previousMemberPhoto = String(member.photo || "") || null;
  }
  if (table === "delegation_members" && u.role === "TEAM") {
    const isAssistant = String(originalMemberRow?.member_type || "").toUpperCase() === "ASSISTANT" || String(originalMemberRow?.role || "").toUpperCase() === "ASSISTANT";
    const editable = await teamCanEditDelegation(originalMemberTeamId || "");
    if (!editable && !isAssistant) return out({ error: "Confirmed delegation details are locked" }, 409);
    if (isAssistant && brusselsDate() > ASSISTANT_DETAILS_DEADLINE) return out({ error: "Assistant details are locked after 31 March 2027" }, 409);
    const requestedType = String(body.member_type ?? body.role ?? "").toUpperCase();
    if (isAssistant && (body.member_type !== undefined || body.role !== undefined) && requestedType !== "ASSISTANT")
      return out({ error: "An assistant position must remain an assistant position" }, 409);
    if (isAssistant && Number(originalMemberRow?.unassigned_assistant || 0) && body.name && body.name !== "Unassigned Assistant") body.unassigned_assistant = 0;
  }
  if (table === "delegation_members") {
    const nextName = String(body.name ?? originalMemberRow?.name ?? "").trim();
    const nextDob = String(body.dob ?? originalMemberRow?.dob ?? "").trim();
    const remainsUnassigned = Number(body.unassigned_assistant ?? originalMemberRow?.unassigned_assistant ?? 0) === 1;
    if (u.role === "TEAM" && !remainsUnassigned && (!nextName || nextName.length > 120 || !isValidDateOnly(nextDob)))
      return out({ error: "Enter the member's name and date of birth" }, 422);
    if (!remainsUnassigned && nextName && nextDob) {
      const duplicate: any = await db().prepare("SELECT id FROM delegation_members WHERE team_id=? AND id!=? AND lower(trim(name))=lower(?) AND COALESCE(dob,'')=? AND COALESCE(unassigned_assistant,0)=0 AND COALESCE(role,'')!='REFEREE' AND COALESCE(member_type,'')!='REFEREE' LIMIT 1").bind(String(originalMemberTeamId || ""), rid, nextName, nextDob).first();
      if (duplicate) return out({ error: "This person is already in the delegation" }, 409);
    }
  }
  if (table === "users" && body.password !== undefined) {
    if (String(body.password).length < 8 || String(body.password).length > 256)
      return out({ error: "Password must contain between 8 and 256 characters" }, 422);
    body.password = await hashPassword(String(body.password));
  }
  if (table === "users") {
    if (body.email !== undefined) {
      const email = String(body.email || "").trim().toLowerCase();
      if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return out({ error: "Enter a valid email address" }, 422);
      const conflict: any = await db().prepare("SELECT id FROM users WHERE lower(email)=? AND id<>? LIMIT 1").bind(email, rid).first();
      if (conflict) return out({ error: "An account already exists with this email address" }, 409);
      body.email = email;
    }
    if (body.name !== undefined) {
      body.name = String(body.name || "").trim();
      if (!body.name || body.name.length > 120) return out({ error: "Name must be between 1 and 120 characters" }, 422);
    }
    if (body.role !== undefined) {
      body.role = String(body.role).toUpperCase();
      if (!["ADMIN", "TEAM", "REFEREE", "SCOREBOARD"].includes(body.role)) return out({ error: "Invalid user role" }, 422);
    }
  }
  if (table === "delegation_members" && (body.role !== undefined || body.member_type !== undefined)) {
    body.member_type = String(body.member_type || body.role || "STAFF").toUpperCase();
    body.role = body.member_type;
    body.player_role = body.player_role ? String(body.player_role).toUpperCase() : null;
    body.staff_role = body.staff_role ? String(body.staff_role).toUpperCase() : null;
    body.classification_points = body.classification_points === "" || body.classification_points === undefined ? null : Number(body.classification_points);
    if (!["PLAYER", "COACH", "STAFF", "TEAM_MANAGER", "ASSISTANT"].includes(body.member_type)) return out({ error: "Choose a valid delegation role" }, 422);
    if (body.member_type === "PLAYER" && !["KEEPER", "T_STICK", "HANDSTICK"].includes(body.player_role)) return out({ error: "Players require a valid playing role" }, 422);
    if (["COACH", "STAFF", "TEAM_MANAGER", "ASSISTANT"].includes(body.member_type)) { body.player_role = null; body.classification_points = null; body.staff_role = body.member_type; body.custom_staff_role = null; }
    if (body.role === "PLAYER") {
      const current: any = await db()
          .prepare("SELECT team_id,role FROM delegation_members WHERE id=?")
          .bind(rid)
          .first(),
        players =
          (
            await db()
              .prepare(
                "SELECT COUNT(*) c FROM delegation_members WHERE team_id=? AND role='PLAYER' AND id!=?",
              )
              .bind(current?.team_id, rid)
              .first<any>()
          )?.c || 0;
      if (players >= 8)
        return out({ error: "This team already has 8 players" }, 409);
    }
  }
  if (table === "matches" && body.status === "live") {
    const row = await db()
      .prepare("SELECT referee_ids FROM matches WHERE id=?")
      .bind(rid)
      .first<any>();
    if (JSON.parse(row?.referee_ids || "[]").length !== 2)
      return out({ error: "Two referees required" }, 422);
  }
  if (table === "matches" && body.status === "finished") {
    const row: any = await db()
        .prepare("SELECT home_score,away_score FROM matches WHERE id=?")
        .bind(rid)
        .first(),
      count =
        (
          await db()
            .prepare("SELECT COUNT(*) c FROM goal_events WHERE match_id=?")
            .bind(rid)
            .first<any>()
        )?.c || 0;
    if (count !== Number(row?.home_score || 0) + Number(row?.away_score || 0))
      return out(
        {
          error:
            "Every goal must be linked to a player before this match can be finished",
        },
        409,
      );
  }
  if (table === "matches" && (body.match_date || body.start_time || body.referee_ids)) {
    const current: any = await db()
      .prepare("SELECT match_date,start_time,referee_ids FROM matches WHERE id=?")
      .bind(rid)
      .first();
    const date = body.match_date ?? current?.match_date,
      start = body.start_time || current?.start_time,
      refs = body.referee_ids || JSON.parse(current?.referee_ids || "[]"),
      conflict = await db()
        .prepare(
          "SELECT id FROM matches WHERE COALESCE(match_date,'')=COALESCE(?,'') AND start_time=? AND id!=? AND (referee_ids LIKE ? OR referee_ids LIKE ?)",
        )
        .bind(date || null, start, rid, `%${refs[0] || ""}%`, `%${refs[1] || ""}%`)
        .first();
    if (conflict)
      return out(
        {
          error: "A referee is already assigned to another match at this time",
        },
        409,
      );
  }
  if (table === "teams") {
    const currentTeam: any = await db().prepare("SELECT logo,team_photo FROM teams WHERE id=?").bind(rid).first();
    const logo = body.logo === undefined ? String(currentTeam?.logo || "").trim() : String(body.logo || "").trim();
    if (!logo || logo.length > 2048) return out({ error: "A team logo is required" }, 422);
    if (body.logo !== undefined) body.logo = logo;
    if (u.role === "TEAM") {
      for (const field of ["logo", "team_photo"] as const) {
        if (body[field] === undefined) continue;
        const next = String(body[field] || "").trim(), current = String(currentTeam?.[field] || "").trim();
        if (next && next !== current && !isOwnedUploadReference(next, u.id))
          return out({ error: "Upload a new image before changing team media" }, 403);
        body[field] = next || null;
      }
    }
    if (body.name !== undefined) {
      body.name = String(body.name || "").trim();
      if (body.name.length < 2 || body.name.length > 120) return out({ error: "Team name must be between 2 and 120 characters" }, 422);
    }
    if (body.contact_person !== undefined) {
      body.contact_person = String(body.contact_person || "").trim();
      if (body.contact_person.length > 120) return out({ error: "Contact name must be 120 characters or fewer" }, 422);
    }
    const contactEmail = String(body.contact_email || "").trim().toLowerCase();
    const expectedDelegation = Number(body.expected_delegation_size);
    if (body.contact_email !== undefined && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)) return out({ error: "A valid contact email address is required" }, 422);
    if (body.expected_delegation_size !== undefined && (!Number.isInteger(expectedDelegation) || expectedDelegation < 1 || expectedDelegation > 16)) return out({ error: "Expected delegation size must be a whole number between 1 and 16" }, 422);
    if (body.contact_email !== undefined) body.contact_email = contactEmail;
    const parts = [body.address_street, body.address_number, body.address_postal_code, body.address_city, body.address_country].filter((value) => String(value || "").trim());
    if (parts.length) body.address = parts.join(" ");
  }
  if (table === "delegation_members" && u.role === "TEAM" && body.photo !== undefined) {
    const current: any = await db().prepare("SELECT photo FROM delegation_members WHERE id=? AND team_id=?").bind(rid, u.teamId).first();
    const next = String(body.photo || "").trim(), currentPhoto = String(current?.photo || "").trim();
    if (next && next !== currentPhoto && !isOwnedUploadReference(next, u.id))
      return out({ error: "Upload a new photo before assigning it to a delegation member" }, 403);
    body.photo = next || null;
  }
  if (table === "tournaments") {
    const limits: Record<string, number> = {
      venue_name: 120, venue_address: 300, parking_info: 1600,
      accessibility_info: 1600, hotel_name: 120, hotel_address: 300,
      hotel_checkin: 40, hotel_checkout: 40,
      hotel_accessibility_info: 1600, hotel_info: 2000,
      opening_hours: 1200, catering_info: 1600, visitor_info: 2000,
      award_info: 1200, format_rules: 4000,
    };
    for (const [field, limit] of Object.entries(limits)) {
      if (body[field] === undefined) continue;
      body[field] = String(body[field] ?? "").trim();
      if (body[field].length > limit) return out({ error: `${field.replaceAll("_", " ")} must be ${limit} characters or fewer` }, 422);
    }
    if (body.chatbot_knowledge !== undefined) {
      const rawKnowledge = String(body.chatbot_knowledge ?? "").trim();
      if (rawKnowledge.length > 180_000) return out({ error: "AI Knowledge must be 180 KB or smaller" }, 422);
      if (rawKnowledge.startsWith("[")) {
        let entries: unknown;
        try { entries = JSON.parse(rawKnowledge); } catch { return out({ error: "AI Knowledge must be valid JSON" }, 422); }
        if (!Array.isArray(entries) || entries.length > 40) return out({ error: "Add no more than 40 AI Knowledge entries" }, 422);
        const cleanEntries: { title: string; content: string }[] = [];
        for (const entry of entries) {
          if (!entry || typeof entry !== "object") return out({ error: "Each AI Knowledge entry needs a title and information" }, 422);
          const title = String((entry as any).title || "").trim();
          const content = String((entry as any).content || "").trim();
          if (!title || title.length > 120 || !content || content.length > 4000)
            return out({ error: "Each AI Knowledge entry needs a title (up to 120 characters) and information (up to 4,000 characters)" }, 422);
          cleanEntries.push({ title, content });
        }
        body.chatbot_knowledge = JSON.stringify(cleanEntries);
      } else {
        // Accept the prior free-text field until an administrator opens and saves it.
        if (rawKnowledge.length > 20_000) return out({ error: "Existing AI Knowledge must be 20,000 characters or fewer" }, 422);
        body.chatbot_knowledge = rawKnowledge;
      }
    }
  }
  if (table === "matches") body.court = "Court 1";
  const cols = resources[table].filter(
    (k) => body[k] !== undefined && k !== "version",
  );
  if (!cols.length) return out({ error: "No changes supplied" }, 422);
  const vals = cols.map((k) =>
    ["team_ids", "referee_ids", "data"].includes(k)
      ? JSON.stringify(body[k])
      : body[k],
  );
  const teamDelegationGuard = table === "delegation_members" && u.role === "TEAM"
    ? ` AND EXISTS (SELECT 1 FROM teams WHERE teams.id=delegation_members.team_id AND ((teams.delegation_status='Draft' AND (?<=? OR teams.delegation_exception_open=1)) OR ((delegation_members.member_type='ASSISTANT' OR delegation_members.role='ASSISTANT') AND ?<=?)))`
    : "";
  const playerLimitGuard = table === "delegation_members" && (body.role === "PLAYER" || body.member_type === "PLAYER")
    ? " AND (SELECT COUNT(*) FROM delegation_members AS player_count WHERE player_count.team_id=delegation_members.team_id AND (player_count.role='PLAYER' OR player_count.member_type='PLAYER') AND player_count.id<>delegation_members.id)<8"
    : "";
  const teamEditDate = brusselsDate();
  const result = await db()
    .prepare(
      `UPDATE ${table} SET ${cols.map((k) => `${k}=?`).join(",")},updated_at=?${table === "matches" ? ",version=version+1" : ""} WHERE id=?${teamDelegationGuard}${playerLimitGuard}${body.version !== undefined ? " AND version=?" : ""}`,
    )
    .bind(
      ...vals,
      now(),
      rid,
      ...(teamDelegationGuard ? [teamEditDate, FINAL_DELEGATION_DEADLINE, teamEditDate, ASSISTANT_DETAILS_DEADLINE] : []),
      ...(body.version !== undefined ? [body.version] : []),
    )
    .run();
  if (!result.meta.changes)
    return out({ error: "Record changed by another user" }, 409);
  if (table === "teams" && u.role === "TEAM" && String(u.teamId || "") === rid) {
    const savedTeam: any = await db().prepare("SELECT name,address_country,contact_person,contact_email,phone,logo,expected_delegation_size FROM teams WHERE id=?").bind(rid).first();
    const email = String(savedTeam?.contact_email || "").trim();
    const expected = Number(savedTeam?.expected_delegation_size);
    const setupComplete = Boolean(
      String(savedTeam?.name || "").trim() &&
      String(savedTeam?.address_country || "").trim() &&
      String(savedTeam?.contact_person || "").trim() &&
      /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) &&
      String(savedTeam?.logo || "").trim() &&
      Number.isInteger(expected) &&
      expected >= 1 &&
      expected <= 16
    );
    if (setupComplete)
      await db().prepare("UPDATE teams SET portal_setup_completed=1 WHERE id=?").bind(rid).run();
  }
  if (table === "teams" && body.expected_delegation_size !== undefined) {
    const expected = Math.min(16, Math.max(0, Number(body.expected_delegation_size || 0)));
    const requiredRooms = Math.ceil(expected / 2);
    const currentRooms: any = await db().prepare("SELECT COUNT(*) count FROM rooms WHERE team_id=?").bind(rid).first();
    for (let index = Number(currentRooms?.count || 0); index < requiredRooms; index++) {
      await db().prepare("INSERT INTO rooms (id,number,capacity,locked,team_id,created_at,updated_at) VALUES (?,?,?,?,?,?,?)").bind(uuid(), "", 2, 0, rid, now(), now()).run();
    }
  }
  if (table === "teams") {
    const preparationOnly = new Set(["emergency_contact_name","emergency_contact_phone","expected_delegation_size"]);
    const changedTeamFields = cols.filter((field) => String(originalTeamRow?.[field] ?? "") !== String(body[field] ?? ""));
    if (changedTeamFields.some((field) => !preparationOnly.has(field)))
      await invalidateTeamConfirmationAfterEdit(rid);
  }
  if (table === "delegation_members" && u.role === "ADMIN" && await delegationState(originalMemberTeamId || "") === "Confirmed")
    await syncConfirmedBalanceInvoice(originalMemberTeamId || "", u);
  if (table === "matches" && (body.match_date !== undefined || body.start_time !== undefined || body.court !== undefined)) {
    const scheduleFields: string[] = [], scheduleValues: any[] = [];
    if (body.match_date !== undefined) { scheduleFields.push("match_date=?"); scheduleValues.push(body.match_date || null); }
    if (body.start_time !== undefined) { scheduleFields.push("start_time=?"); scheduleValues.push(body.start_time || null); }
    if (body.court !== undefined) { scheduleFields.push("court=?"); scheduleValues.push(body.court || null); }
    if (scheduleFields.length) {
      scheduleValues.push(now(), rid);
      await db().prepare(`UPDATE schedule_items SET ${scheduleFields.join(",")},updated_at=? WHERE match_id=? AND active=1`).bind(...scheduleValues).run();
    }
  }
  if (table === "rooms") {
    const affected = (
      await db()
        .prepare(
          "SELECT DISTINCT m.team_id FROM room_assignments ra JOIN delegation_members m ON m.id=ra.member_id WHERE ra.room_id=?",
        )
        .bind(rid)
        .all()
    ).results as any[];
    const affectedTeamIds = new Set<string>(
      affected.map((item: any) => String(item.team_id || "")).filter(Boolean),
    );
    if (body.team_id) affectedTeamIds.add(String(body.team_id));
    for (const teamId of affectedTeamIds)
      await syncRoomFinancials(teamId, u);
  }
  if (
    table === "delegation_members" &&
    previousMemberPhoto &&
    body.photo !== undefined &&
    String(body.photo || "").trim() !== previousMemberPhoto
  ) {
    await removeUnreferencedBlob(previousMemberPhoto);
  }
  await log(u, "UPDATE", table, rid, {
    changedFields: cols.filter((field) => field !== "password").sort(),
    ...(table === "users" && body.password ? { credentialReset: true } : {}),
  });
  return out({ ok: true, id: rid });
  } catch (error: unknown) {
    const requestId = logServerError(req, error);
    return new NextResponse(JSON.stringify({ error: "We could not complete that update. Please try again.", requestId }), {
      status: 500,
      headers: { ...securityHeaders, "Content-Type": "application/json", "X-Request-ID": requestId },
    });
  }
}
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ path?: string[] }> },
) {
  if (!acceptsMutation(req)) return out({ error: "Cross-site request blocked" }, 403);
  const parts = (await params).path || [],
    table = mapName(parts[0]),
    rid = parts[1],
    contentLength = Number(req.headers.get("content-length") || 0);
  if (contentLength > MAX_JSON_BODY_BYTES) return out({ error: "Request body is too large" }, 413);
  const bodyResult = await readJsonObject(req);
  if (!bodyResult.ok) return out({ error: bodyResult.error }, bodyResult.status);
  const u = (await session(req)) as SessionUser,
    body: any = bodyResult.value;
  try {
  if (parts[0] === "tournaments" && parts[2] === "practical-images" && ["venue", "hotel"].includes(parts[3] || "") && rid) {
    if (!permit(u, ["ADMIN"])) return out({ error: "Forbidden" }, 403);
    await ensureMediaSchema();
    await ensureScheduleSchema();
    const column = parts[3] === "venue" ? "venue_image" : "hotel_image",
      current: any = await db().prepare(`SELECT id,${column} image FROM tournaments WHERE id=?`).bind(rid).first();
    if (!current) return out({ error: "Tournament edition not found" }, 404);
    await db().prepare(`UPDATE tournaments SET ${column}=NULL,updated_at=? WHERE id=?`).bind(now(), rid).run();
    await removeUnreferencedBlob(current.image);
    await log(u, "DELETE", `tournament_${parts[3]}_image`, rid).catch((error) => {
      console.error(JSON.stringify({ event: "practical_image_audit_failed", tournamentId: rid, error: error instanceof Error ? error.name : "UnknownError" }));
    });
    return out({ ok: true });
  }
  if (parts[0] === "schedule_items" && rid) {
    if (!permit(u, ["ADMIN"])) return out({ error: "Forbidden" }, 403);
    await ensureScheduleSchema();
    const result = await removeMatchAndScheduleItem(db(), undefined, rid);
    if (result.notFound) return out({ error: "Schedule item not found" }, 404);
    if (result.locked) return out({ error: "This match is confirmed and locked" }, 423);
    await log(u, "DELETE", result.deletedMatch ? "matches" : "schedule_items", result.matchId || rid, { scheduleItemId: rid });
    return out({ ok: true, deletedMatch: result.deletedMatch });
  }
  if (parts[0] === "tournaments" && rid) {
    if (!permit(u, ["ADMIN"])) return out({ error: "Forbidden" }, 403);
    const tournament: any = await db().prepare("SELECT id,name,active FROM tournaments WHERE id=?").bind(rid).first();
    if (!tournament) return out({ error: "Tournament edition not found" }, 404);
    if (tournament.active) return out({ error: "Activate another tournament edition before deleting this one" }, 409);
    const admins: any[] = (await db().prepare("SELECT password FROM users WHERE role='ADMIN' AND active=1").all()).results as any[];
    const valid = await Promise.all(admins.map((admin) => verifyPassword(String(body.password || ""), String(admin.password || ""))));
    if (!valid.some(Boolean)) return out({ error: "Admin password is incorrect" }, 403);
    const matches = (await db().prepare("SELECT id FROM matches WHERE tournament_id=?").bind(rid).all()).results as any[];
    await db().batch([
      db().prepare("DELETE FROM schedule_items WHERE tournament_id=?").bind(rid),
      ...matches.flatMap((match) => [
        db().prepare("DELETE FROM goal_events WHERE match_id=?").bind(match.id),
        db().prepare("DELETE FROM match_events WHERE match_id=?").bind(match.id),
      ]),
      db().prepare("DELETE FROM matches WHERE tournament_id=?").bind(rid),
      db().prepare("DELETE FROM groups WHERE tournament_id=?").bind(rid),
      db().prepare("DELETE FROM preregistrations WHERE tournament_id=?").bind(rid),
      db().prepare("DELETE FROM tournaments WHERE id=? AND active=0").bind(rid),
    ]);
    await log(u, "DELETE_TOURNAMENT", "tournament", rid, { name: tournament.name, matches: matches.length });
    return out({ ok: true, deletedMatches: matches.length });
  }
  if (parts[0] === "finance" && parts[1] === "invoices" && parts[2]) {
    if (!permit(u, ["ADMIN"])) return out({ error: "Forbidden" }, 403);
    await ensureFinanceSchema();
    const invoiceId = parts[2];
    const invoice: any = await db().prepare("SELECT id FROM invoices WHERE id=?").bind(invoiceId).first();
    if (!invoice) return out({ error: "Invoice not found" }, 404);
    const payment: any = await db().prepare("SELECT id FROM finance_payments WHERE invoice_id=? LIMIT 1").bind(invoiceId).first();
    if (payment) {
      await db().prepare("UPDATE invoices SET status='cancelled',updated_at=? WHERE id=?").bind(now(), invoiceId).run();
      await log(u, "CANCEL_INVOICE", "invoice", invoiceId);
      return out({ ok: true, cancelled: true });
    }
    await db().prepare("DELETE FROM invoices WHERE id=?").bind(invoiceId).run();
    await log(u, "DELETE_INVOICE", "invoice", invoiceId);
    return out({ ok: true, deleted: true });
  }
  if (parts[0] === "goal-events" && rid) {
    const event: any = await db()
      .prepare(
        "SELECT ge.*,m.home_team_id FROM goal_events ge JOIN matches m ON m.id=ge.match_id WHERE ge.id=?",
      )
      .bind(rid)
      .first();
    if (!event || !(await mayControlMatch(u)))
      return out({ error: "Goal not found or forbidden" }, 404);
    const locked: any = await db().prepare("SELECT confirmed FROM matches WHERE id=?").bind(event.match_id).first();
    if (locked?.confirmed) return out({ error: "This match is confirmed and locked" }, 423);
    const column =
      event.team_id === event.home_team_id ? "home_score" : "away_score";
    await db().batch([
      db().prepare("DELETE FROM goal_events WHERE id=?").bind(rid),
      db()
        .prepare(
          `UPDATE matches SET ${column}=MAX(0,${column}-1),version=version+1,updated_at=? WHERE id=?`,
        )
        .bind(now(), event.match_id),
    ]);
    await log(u, "DELETE_GOAL", "match", event.match_id, {
      goalEventId: rid,
      playerId: event.player_id,
    });
    return out({ ok: true });
  }
  if (parts[0] === "match-events" && rid) {
    const event: any = await db().prepare("SELECT * FROM match_events WHERE id=?").bind(rid).first();
    if (!event || !(await mayControlMatch(u))) return out({ error: "Event not found or forbidden" }, 404);
    const locked: any = await db().prepare("SELECT confirmed FROM matches WHERE id=?").bind(event.match_id).first();
    if (locked?.confirmed) return out({ error: "This match is confirmed and locked" }, 423);
    await db().prepare("DELETE FROM match_events WHERE id=?").bind(rid).run();
    await log(u, "DELETE_MATCH_EVENT", "match", event.match_id, { eventId: rid, type: event.type });
    return out({ ok: true });
  }
  if (parts[0] === "messages" && parts[1] === "conversation" && parts[2]) {
    if (!u) return out({ error: "Unauthorized" }, 401);
    await ensureMessagesSchema();
    const other = parts[2];
    await db().batch([
      db()
        .prepare(
          "UPDATE messages SET deleted_by_sender=1 WHERE sender_user_id=? AND recipient_user_id=?",
        )
        .bind(u.id, other),
      db()
        .prepare(
          "UPDATE messages SET deleted_by_recipient=1 WHERE recipient_user_id=? AND sender_user_id=?",
        )
        .bind(u.id, other),
    ]);
    return out({ ok: true });
  }
  if (parts[0] === "messages" && rid) {
    if (!u) return out({ error: "Unauthorized" }, 401);
    await ensureMessagesSchema();
    const result = await db()
      .prepare(
        "UPDATE messages SET deleted_by_sender=CASE WHEN sender_user_id=? THEN 1 ELSE deleted_by_sender END,deleted_by_recipient=CASE WHEN recipient_user_id=? THEN 1 ELSE deleted_by_recipient END WHERE id=? AND (sender_user_id=? OR recipient_user_id=?)",
      )
      .bind(u.id, u.id, rid, u.id, u.id)
      .run();
    if (!Number(result.meta.changes || 0)) return out({ error: "Message not found" }, 404);
    return out({ ok: true });
  }
  if (parts[0] === "contacts" && rid) {
    if (!permit(u, ["ADMIN"])) return out({ error: "Forbidden" }, 403);
    await db()
      .prepare("DELETE FROM organization_contacts WHERE id=?")
      .bind(rid)
      .run();
    await log(u, "DELETE", "organization_contact", rid);
    return out({ ok: true });
  }
  if (!rid || !resources[table] || !u) return out({ error: "Forbidden" }, 403);
  let memberTeamId: string | null = null;
  if (table === "delegation_members") {
    await ensureConsentSchema();
    await ensureTeamPreparationSchema();
    const member = await db()
      .prepare("SELECT * FROM delegation_members WHERE id=?")
      .bind(rid)
      .first<any>();
    if (!member) return out({ error: "Delegation member not found" }, 404);
    memberTeamId = String(member.team_id);
    if (u.role === "TEAM" && memberTeamId !== u.teamId)
      return out({ error: "Forbidden" }, 403);
    if (u.role !== "TEAM" && u.role !== "ADMIN")
      return out({ error: "Forbidden" }, 403);
    if (u.role === "TEAM" && !(await teamCanEditDelegation(memberTeamId)))
      return out({ error: "The Final Delegation List is locked. Contact PCF BATTLE to request an exceptional change." }, 409);
  } else if (u.role !== "ADMIN") return out({ error: "Forbidden" }, 403);
  if (table === "matches") {
    await ensureScheduleSchema();
    const result = await removeMatchAndScheduleItem(db(), rid);
    if (result.notFound) return out({ error: "Match not found" }, 404);
    if (result.locked) return out({ error: "This match is confirmed and locked" }, 423);
    await log(u, "DELETE", table, rid);
    return out({ ok: true });
  }
  if (table === "rooms") {
    const assigned: any = await db().prepare("SELECT COUNT(*) c FROM room_assignments WHERE room_id=?").bind(rid).first();
    if (Number(assigned?.c || 0) > 0) return out({ error: "Remove all people from this room before deleting it" }, 409);
  }
  if (table === "groups") {
    const group: any = await db().prepare("SELECT * FROM groups WHERE id=?").bind(rid).first();
    if (!group) return out({ error: "Group not found" }, 404);
    const matches = (await db().prepare("SELECT id FROM matches WHERE group_id=?").bind(group.name).all()).results as any[];
    for (const m of matches) { await db().prepare("DELETE FROM schedule_items WHERE match_id=?").bind(m.id).run(); await db().prepare("DELETE FROM goal_events WHERE match_id=?").bind(m.id).run(); await db().prepare("DELETE FROM match_events WHERE match_id=?").bind(m.id).run(); await db().prepare("DELETE FROM matches WHERE id=?").bind(m.id).run(); }
    await db().prepare("UPDATE teams SET group_id=NULL,updated_at=? WHERE group_id=? OR group_id=?").bind(now(),group.name,`group-${group.name}`).run();
    await db().prepare("DELETE FROM groups WHERE id=?").bind(rid).run();
    await log(u,"DELETE",table,rid,{deletedMatches:matches.length}); return out({ok:true,deletedMatches:matches.length});
  }
  await db().prepare(`DELETE FROM ${table} WHERE id=?`).bind(rid).run();
  if (table === "delegation_members" && memberTeamId && u.role === "ADMIN" && await delegationState(memberTeamId) === "Confirmed")
    await syncConfirmedBalanceInvoice(memberTeamId, u);
  await log(u, "DELETE", table, rid);
  return out({ ok: true });
  } catch (error: unknown) {
    const requestId = logServerError(req, error);
    return new NextResponse(JSON.stringify({ error: "We could not complete that deletion. Please try again.", requestId }), {
      status: 500,
      headers: { ...securityHeaders, "Content-Type": "application/json", "X-Request-ID": requestId },
    });
  }
}
