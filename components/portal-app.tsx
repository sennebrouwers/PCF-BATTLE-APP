"use client";

import {
  FormEvent,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ChangeEvent, ReactNode } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  CalendarDays,
  ChevronRight,
  CircleDollarSign,
  CircleAlert,
  ClipboardList,
  ClipboardCheck,
  Download,
  FileText,
  Euro,
  Hotel,
  Info,
  LayoutDashboard,
  Link2,
  LogOut,
  MapPin,
  Mail,
  MoreVertical,
  Paperclip,
  Smile,
  ArrowLeft,
  Reply,
  Pencil,
  CheckCheck,
  Menu,
  Minus,
  Phone,
  Plus,
  RefreshCw,
  Search,
  Send,
  Settings,
  Shield,
  Swords,
  Trash2,
  Trophy,
  UserRoundCog,
  Utensils,
  Users,
  Zap,
  Monitor,
} from "lucide-react";
import ThemeToggle from "@/components/theme-toggle";
import { sponsorAlt } from "@/lib/sponsor-alt";
import { PCF_BATTLE_2027 } from "@/lib/powerchair-battle-2027";
import { brusselsDateKey } from "@/lib/delegation-payment-workflow";
const ScheduleWorkspaceLazy = lazy(() => import("@/components/schedule-workspace"));
const BracketBuilderLazy = lazy(() => import("@/components/bracket-builder"));
const GroupBuilderLazy = lazy(() => import("@/components/group-builder"));
const lazyFallback = <div className="panel loading-state" aria-busy="true">Loading workspace…</div>;
const ScheduleWorkspace = ({ refresh, onMatchesChanged }: { refresh: number; onMatchesChanged?: () => Promise<unknown> | void }) => <Suspense fallback={lazyFallback}><ScheduleWorkspaceLazy refresh={refresh} onMatchesChanged={onMatchesChanged} /></Suspense>;
const BracketBuilder = ({ refresh }: { refresh: number }) => <Suspense fallback={lazyFallback}><BracketBuilderLazy refresh={refresh} /></Suspense>;
const GroupBuilder = ({ refresh = 0 }: { refresh?: number }) => <Suspense fallback={lazyFallback}><GroupBuilderLazy refresh={refresh} /></Suspense>;
import { toast, Toaster } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { errorMessage } from "@/types/app";

type Role = "admin" | "team" | "referee" | "scoreboard";
type Row = Record<string, any>;
type InvoiceBalance = Row & { paid: number; remaining: number };
type UserManagementGroup = "admin" | "referees" | "teams";
type TeamOverviewPayload = Row & {
  matches?: Row[];
  team?: Row;
  members?: Row[];
  rooms?: Row[];
  roomCost?: number;
};
type HealthCheck = { ready?: boolean; issues?: string[] };
type ReportEvent = Row & {
  created_at?: string;
  clock?: string;
  team_name?: string;
  player_name?: string;
  type?: string;
  details?: unknown;
};
const teamColors = [
  "#ec4899",
  "#f97316",
  "#8b5cf6",
  "#0ea5e9",
  "#ef4444",
  "#eab308",
  "#10b981",
  "#64748b",
];
function WhatsAppIcon() {
  return <svg className="whatsapp-icon" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 2a9.8 9.8 0 0 0-8.47 14.75L2 22l5.43-1.5A9.8 9.8 0 1 0 12 2Zm0 17.8a8 8 0 0 1-4.08-1.12l-.29-.17-3.22.89.91-3.13-.19-.31A8 8 0 1 1 12 19.8Zm4.38-5.98c-.24-.12-1.42-.7-1.64-.78-.22-.08-.38-.12-.55.12-.16.24-.62.78-.76.94-.14.16-.28.18-.52.06-1.4-.7-2.32-1.25-3.25-2.8-.25-.43.25-.4.71-1.33.08-.16.04-.3-.02-.42-.06-.12-.55-1.32-.75-1.8-.2-.47-.4-.4-.55-.41h-.47c-.16 0-.43.06-.65.3-.22.24-.85.83-.85 2.02s.87 2.35.99 2.51c.12.16 1.71 2.61 4.15 3.66 1.54.67 2.14.73 2.91.61.47-.07 1.42-.58 1.62-1.15.2-.57.2-1.05.14-1.15-.06-.1-.22-.16-.46-.28Z" /></svg>;
}
const nav = {
  admin: [
    ["dashboard", "Dashboard", LayoutDashboard],
    ["operations", "Operations", Zap],
    ["messages", "Messages", Mail],
    ["contacts", "Contacts", Phone],
    ["teams", "Teams", Users],
    ["tournament", "Tournament settings", Trophy],
    ["matches", "Matches", Swords],
    ["control", "Game control", Monitor],
    ["delegation", "Delegation", ClipboardList],
    ["confirmations", "Registration Review", ClipboardList],
    ["mvp", "MVP voting", Trophy],
    ["rooms", "Rooms", Hotel],
    ["costs", "Finance", CircleDollarSign],
    ["sponsors", "Sponsors", Trophy],
    ["links", "Links", Link2],
    ["users", "Admin Panel", UserRoundCog],
    ["settings", "Settings", Settings],
  ],
  team: [
    ["overview", "Overview", LayoutDashboard],
    ["tournament-info", "Tournament info", Trophy],
    ["messages", "Messages", Mail],
    ["contacts", "Contacts", Phone],
    ["delegation", "Delegation", Users],
    ["rooms", "Rooms", Hotel],
    ["info", "Team Info", Shield],
    ["documents", "Documents", FileText],
    ["review", "Team Confirmation", ClipboardCheck],
    ["finance", "Payments", CircleDollarSign],
  ],
  referee: [
    ["matches", "My matches", Swords],
    ["messages", "Messages", Mail],
    ["contacts", "Contacts", Phone],
    ["schedule", "Schedule", CalendarDays],
    ["mvp", "MVP voting", Trophy],
  ],
  scoreboard: [["control", "Match control", Monitor]],
} as const;

const pendingGetRequests = new Map<string, Promise<unknown>>();
const recentGetResponses = new Map<
  string,
  { expiresAt: number; data: unknown }
>();
const GET_CACHE_MS = 30_000;
const MAX_CACHE_ENTRIES = 32;
const CACHEABLE_GETS = new Set(["/tournaments", "/links"]);

class ApiError extends Error {
  status: number;
  code?: string;
  fields?: Record<string, string>;
  requestId?: string;

  constructor(message: string, response: Response, details: Record<string, unknown> = {}) {
    super(message);
    this.name = "ApiError";
    this.status = response.status;
    this.code = typeof details.code === "string" ? details.code : undefined;
    this.fields = details.fields && typeof details.fields === "object" ? details.fields as Record<string, string> : undefined;
    this.requestId = response.headers.get("x-request-id") || undefined;
  }
}

function invalidateGetCache(paths?: string[]) {
  if (!paths?.length) {
    recentGetResponses.clear();
    return;
  }
  for (const key of recentGetResponses.keys()) {
    if (paths.some((path) => key === path || key.startsWith(`${path}?`))) recentGetResponses.delete(key);
  }
}

function cacheDependencies(path: string) {
  if (path.startsWith("/teams") || path.startsWith("/tournaments") || path.startsWith("/links")) return ["/tournaments", "/links"];
  return undefined;
}

function rememberGet(path: string, data: unknown) {
  if (recentGetResponses.size >= MAX_CACHE_ENTRIES) {
    const oldest = recentGetResponses.keys().next().value;
    if (oldest) recentGetResponses.delete(oldest);
  }
  recentGetResponses.set(path, { expiresAt: Date.now() + GET_CACHE_MS, data });
}

function isAbortError(error: unknown) {
  if (!error) return false;
  const value = error as { name?: string; message?: string };
  const message = String(value.message || error).toLowerCase();
  return value.name === "AbortError" ||
    message.includes("signal is aborted") ||
    message.includes("aborted without reason") ||
    message.includes("the operation was aborted");
}

function combineSignals(signal: AbortSignal | null | undefined, timeoutMs: number) {
  const timeoutController = new AbortController();
  const timer = window.setTimeout(() => timeoutController.abort(), timeoutMs);
  if (!signal) return { signal: timeoutController.signal, cancel: () => window.clearTimeout(timer) };
  if (typeof AbortSignal.any === "function") {
    return { signal: AbortSignal.any([signal, timeoutController.signal]), cancel: () => window.clearTimeout(timer) };
  }
  const controller = new AbortController();
  const abort = () => controller.abort(signal.reason);
  if (signal.aborted || timeoutController.signal.aborted) abort();
  signal.addEventListener("abort", abort, { once: true });
  timeoutController.signal.addEventListener("abort", () => controller.abort(), { once: true });
  return { signal: controller.signal, cancel: () => window.clearTimeout(timer) };
}

async function parseApiResponse(response: Response) {
  const contentType = response.headers.get("content-type") || "";
  if (response.status === 204) return null;
  if (contentType.includes("application/json")) return response.json().catch(() => ({}));
  return response.text();
}

async function fetchWithRetry(url: string, init: RequestInit, retries: number) {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const response = await fetch(url, init);
      if (response.status >= 500 && response.status < 600 && attempt < retries) {
        await new Promise((resolve) => window.setTimeout(resolve, 150 * 2 ** attempt + Math.random() * 100));
        continue;
      }
      return response;
    } catch (error) {
      if (init.signal?.aborted || attempt >= retries) throw error;
      await new Promise((resolve) => window.setTimeout(resolve, 150 * 2 ** attempt + Math.random() * 100));
    }
  }
}

async function api(path: string, options: RequestInit = {}) {
  const method = String(options.method || "GET").toUpperCase();
  const cacheable = method === "GET" && CACHEABLE_GETS.has(path);
  if (method === "GET") {
    const cached = recentGetResponses.get(path);
    if (cached && cached.expiresAt > Date.now()) return cached.data;
    if (cached) recentGetResponses.delete(path);
    const pending = pendingGetRequests.get(path);
    if (pending) return pending;
  }
  const request = (async () => {
    const headers = new Headers(options.headers);
    if (options.body) headers.set("Content-Type", "application/json");
    const timeout = method === "GET" ? 15000 : 30000;
    const combined = combineSignals(options.signal, timeout);
    let res: Response;
    try {
      res = await fetchWithRetry(`/api${path}`, {
        ...options,
        headers,
        credentials: "same-origin",
        signal: combined.signal,
      }, method === "GET" ? 2 : 0);
    } finally {
      combined.cancel();
    }
    const data = await parseApiResponse(res);
    if (!res.ok) {
      const details = typeof data === "object" && data !== null ? data as Record<string, unknown> : {};
      throw new ApiError(typeof details.error === "string" ? details.error : `Request failed (${res.status})`, res, details);
    }
    return data;
  })();
  if (method !== "GET") {
    invalidateGetCache(cacheDependencies(path));
    return request;
  }
  pendingGetRequests.set(path, request);
  try {
    const data = await request;
    if (cacheable) rememberGet(path, data);
    return data;
  } finally {
    if (pendingGetRequests.get(path) === request)
      pendingGetRequests.delete(path);
  }
}
type UploadImageOptions = { maxSide?: number; optimizeSmall?: boolean };
const MAX_UPLOAD_FILE_BYTES = 10 * 1024 * 1024;
const UPLOAD_CONTENT_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif", "application/pdf"]);
const uploadableImageTypes = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]);
async function prepareUploadFile(file: File, options: UploadImageOptions = {}) {
  const fileName = file.name.toLowerCase(),
    isImage = file.type.startsWith("image/") || /\.(jpe?g|png|webp|gif|heic|heif|avif|svg)$/.test(fileName);
  if (!isImage) return file;
  if (file.type === "image/svg+xml" || fileName.endsWith(".svg"))
    throw new Error("Please upload a PNG, JPEG, WebP or GIF logo. SVG files aren't supported.");
  const needsConversion = !uploadableImageTypes.has(file.type),
    shouldOptimize = options.optimizeSmall || file.size > 750 * 1024 || needsConversion;
  if (!shouldOptimize) return file;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("This image format could not be processed. Save it as PNG, JPEG or WebP and try again.");
  }
  const maxSide = options.maxSide || 2200;
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext("2d");
  if (!context) {
    bitmap.close();
    throw new Error("This image could not be processed. Save it as PNG, JPEG or WebP and try again.");
  }
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/webp", 0.82),
  );
  if (!blob) {
    if (needsConversion)
      throw new Error("This image format could not be converted. Save it as PNG, JPEG or WebP and try again.");
    return file;
  }
  return needsConversion || blob.size < file.size
    ? new File([blob], `${file.name.replace(/\.[^.]+$/, "")}.webp`, {
        type: "image/webp",
      })
    : file;
}
async function uploadFile(file: File, imageOptions?: UploadImageOptions) {
  const upload = await prepareUploadFile(file, imageOptions);
  if (upload.size > MAX_UPLOAD_FILE_BYTES)
    throw new Error("Files must be 10 MB or smaller. Choose a smaller file and try again.");
  const contentType = upload.type;
  if (!UPLOAD_CONTENT_TYPES.has(contentType))
    throw new Error("Use a PNG, JPEG, WebP, GIF or PDF file.");
  const prepared = await api("/uploads/prepare", {
    method: "POST",
    body: JSON.stringify({ name: upload.name, contentType, size: upload.size }),
  });
  if (!prepared?.presignedUrl || !prepared?.pathname)
    throw new Error("The upload service could not prepare this file. Please try again.");
  let response: Response;
  try {
    response = await fetch(prepared.presignedUrl, {
      method: "PUT",
      headers: { "Content-Type": contentType },
      body: upload,
    });
  } catch {
    throw new Error("Could not reach Vercel Blob. Check your connection and try again.");
  }
  if (!response.ok)
    throw new Error(`Upload to Vercel Blob failed (HTTP ${response.status}). Please try again.`);
  return api("/uploads/verify", {
    method: "POST",
    body: JSON.stringify({
      pathname: prepared.pathname,
      name: file.name,
      contentType,
    }),
  });
}
async function suggestTeamColor(file: File) {
  try {
    const image = await createImageBitmap(file), canvas = document.createElement("canvas");
    canvas.width = canvas.height = 24;
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.drawImage(image, 0, 0, 24, 24);
    const pixels = context.getImageData(0, 0, 24, 24).data;
    let best: { score: number; r: number; g: number; b: number } | null = null;
    for (let i = 0; i < pixels.length; i += 4) {
      const [r, g, b, a] = pixels.slice(i, i + 4), spread = Math.max(r, g, b) - Math.min(r, g, b);
      if (a < 180 || Math.max(r, g, b) > 245 || spread < 18) continue;
      const score = spread * a;
      if (!best || score > best.score) best = { score, r, g, b };
    }
    image.close();
    return best ? `#${[best.r, best.g, best.b].map((v) => v.toString(16).padStart(2, "0")).join("")}` : null;
  } catch { return null; }
}
const fmtMoney = (n: unknown) =>
  new Intl.NumberFormat("en-BE", {
    style: "currency",
    currency: "EUR",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Number(n || 0));
const fmtDate = (s: unknown) =>
  s
    ? new Date(
        /^\d{4}-\d{2}-\d{2}$/.test(String(s)) ? `${s}T12:00:00` : String(s),
      ).toLocaleDateString("en-BE")
    : "—";
const matchStamp = (match: Row) =>
  `${match.match_date || "9999-12-31"}T${match.start_time || "23:59"}`;
function getInvoiceBalances(finance: Row | undefined) {
  const paidByInvoice = new Map<string, number>();
  for (const payment of Array.isArray(finance?.payments) ? finance.payments : []) {
    const invoiceId = String(payment.invoice_id || "");
    if (invoiceId) paidByInvoice.set(invoiceId, (paidByInvoice.get(invoiceId) || 0) + Number(payment.amount || 0));
  }
  return (Array.isArray(finance?.invoices) ? finance.invoices : [])
    .filter((invoice: Row) => invoice.status !== "cancelled")
    .map((invoice: Row): InvoiceBalance => {
      const paid = paidByInvoice.get(String(invoice.id)) || 0;
      return { ...invoice, paid, remaining: Math.max(0, Number(invoice.total_amount || 0) - paid) };
    });
}
function isInvoiceOverdue(invoice: Row) {
  const dueDate = String(invoice.due_at || "").slice(0, 10);
  const todayKey = brusselsDateKey(new Date());
  return dueDate.length === 10 && dueDate < todayKey && Number(invoice.remaining || 0) > 0.009;
}
function humanizeAuditAction(value: unknown) {
  const words = String(value || "").replaceAll("_", " ").trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return "updated";
  const verbs: Record<string, string> = { create: "created", update: "updated", delete: "deleted", approve: "approved", select: "selected", send: "sent", reset: "reset" };
  words[0] = verbs[words[0]] || words[0];
  return words.join(" ");
}
function humanizeAuditEntity(value: unknown) {
  return String(value || "record").replaceAll("_", " ").replace(/\s+/g, " ").trim().toLowerCase();
}
const sortMatches = (a: Row, b: Row) =>
  matchStamp(a).localeCompare(matchStamp(b));

function Modal({
  title,
  open,
  onOpenChange,
  className = "",
  description,
  children,
}: {
  title: string;
  open: boolean;
  onOpenChange: (v: boolean) => void;
  className?: string;
  description?: string;
  children: ReactNode;
}) {
  const compactDialog =
    className.includes("confirm-dialog") ||
    className.includes("member-details-dialog") ||
    className.includes("admin-room-dialog");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className={`portal-dialog ${className}`}
        style={{
          position: "fixed",
          left: "50%",
          top: "50%",
          right: "auto",
          bottom: "auto",
          inset: "auto",
          transform: "translate(-50%, -50%)",
          translate: "none",
          display: "flex",
          flexDirection: "column",
          boxSizing: "border-box",
          width: "min(1180px, calc(100vw - 24px))",
          maxWidth: "calc(100vw - 24px)",
          height: compactDialog ? "auto" : "min(900px, calc(100dvh - 24px))",
          maxHeight: "calc(100dvh - 24px)",
          minHeight: 0,
          margin: 0,
          overflow: "hidden",
        }}
      >
        <DialogHeader className="modal-header">
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
        </DialogHeader>
        <div
          className="modal-body"
          style={{
            display: "flex",
            flex: compactDialog ? "0 0 auto" : "1 1 0",
            flexDirection: "column",
            minHeight: 0,
            height: compactDialog ? "auto" : 0,
            overflow: compactDialog ? "visible" : "hidden",
          }}
        >
          {children}
        </div>
      </DialogContent>
    </Dialog>
  );
}
function Field({
  label,
  name,
  defaultValue = "",
  type = "text",
  required = false,
  minLength,
  min,
  max,
  step,
  placeholder,
  value,
  onChange,
  autoComplete,
  children,
}: {
  label: string;
  name: string;
  defaultValue?: string | number | readonly string[];
  type?: string;
  required?: boolean;
  minLength?: number;
  min?: number;
  max?: number;
  step?: number;
  placeholder?: string;
  value?: string;
  onChange?: (event: ChangeEvent<HTMLInputElement>) => void;
  autoComplete?: string;
  children?: ReactNode;
}) {
  const fieldChildren =
    name === "method" ? (
      <select name="method">
        <option value="BANK_TRANSFER">Bank transfer</option>
      </select>
    ) : (
      children
    );
  const fieldDefaultValue = defaultValue;
  return (
    <label className="portal-field">
      <span>
        {label}
        {required && (
          <i className="required-mark" aria-hidden="true">
            *
          </i>
        )}
      </span>
      {fieldChildren || (
        <input
          name={name}
          type={type}
          defaultValue={fieldDefaultValue ?? ""}
          required={required}
          minLength={minLength}
          min={min}
          max={max}
          step={step}
          placeholder={placeholder}
          value={value}
          onChange={onChange}
          autoComplete={autoComplete}
        />
      )}
    </label>
  );
}
type AiKnowledgeDraft = { title: string; content: string };
function AiKnowledgeEditor({ initialValue = "" }: { initialValue: string }) {
  const [entries, setEntries] = useState<AiKnowledgeDraft[]>(() => {
    const raw = String(initialValue || "").trim();
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.filter((entry) => entry && typeof entry.title === "string" && typeof entry.content === "string");
    } catch {}
    const paragraphs = raw.split(/\n\s*\n/).map((part) => part.trim()).filter(Boolean);
    const blocks: string[] = [];
    let block = "";
    for (const paragraph of paragraphs) for (let offset = 0; offset < paragraph.length; offset += 4000) {
      const part = paragraph.slice(offset, offset + 4000);
      if (block && block.length + part.length + 2 > 4000) { blocks.push(block); block = ""; }
      block = block ? `${block}\n\n${part}` : part;
    }
    if (block) blocks.push(block);
    return blocks.map((content, index) => ({ title: blocks.length > 1 ? `Existing tournament information ${index + 1}` : "Existing tournament information", content }));
  });
  const updateEntry = (index: number, key: keyof AiKnowledgeDraft, value: string) => {
    setEntries((current) => current.map((entry, entryIndex) => entryIndex === index ? { ...entry, [key]: value } : entry));
  };
  return <div className="portal-field wide ai-knowledge-editor">
    <span>AI Knowledge</span>
    <p className="form-help">Add useful public tournament facts that are not covered by the settings above. The assistant uses these entries alongside the live schedule, results, teams and venue information.</p>
    <input type="hidden" name="chatbot_knowledge" value={JSON.stringify(entries)} />
    {entries.map((entry, index) => <fieldset className="ai-knowledge-entry" key={index}>
      <legend>Knowledge {index + 1}</legend>
      <label className="portal-field"><span>Title</span><input required value={entry.title} maxLength={120} onChange={(event) => updateEntry(index, "title", event.target.value)} placeholder="Airport" /></label>
      <label className="portal-field"><span>Information</span><textarea required value={entry.content} maxLength={4000} rows={4} onChange={(event) => updateEntry(index, "content", event.target.value)} placeholder="Nearest airport, transfer options, and useful travel details" /></label>
      <button className="btn danger small" type="button" onClick={() => setEntries((current) => current.filter((_, entryIndex) => entryIndex !== index))}><Trash2 aria-hidden="true" size={15} /> Remove knowledge</button>
    </fieldset>)}
    <button className="btn secondary small ai-knowledge-add" type="button" onClick={() => setEntries((current) => [...current, { title: "", content: "" }])}><Plus aria-hidden="true" size={16} /> Add knowledge</button>
  </div>;
}
const callingCodes = [
  ["BE", "🇧🇪 Belgium", "+32"],
  ["NL", "🇳🇱 Netherlands", "+31"],
  ["DE", "🇩🇪 Germany", "+49"],
  ["FR", "🇫🇷 France", "+33"],
  ["GR", "🇬🇷 Greece", "+30"],
  ["GB", "🇬🇧 United Kingdom", "+44"],
  ["ES", "🇪🇸 Spain", "+34"],
  ["IT", "🇮🇹 Italy", "+39"],
  ["CH", "🇨🇭 Switzerland", "+41"],
  ["US", "🇺🇸 United States", "+1"],
];
const teamCountryOptions = [
  "Afghanistan",
  "Albania",
  "Algeria",
  "Andorra",
  "Angola",
  "Antigua and Barbuda",
  "Argentina",
  "Armenia",
  "Australia",
  "Austria",
  "Azerbaijan",
  "Bahamas",
  "Bahrain",
  "Bangladesh",
  "Barbados",
  "Belarus",
  "Belgium",
  "Belize",
  "Benin",
  "Bhutan",
  "Bolivia",
  "Bosnia and Herzegovina",
  "Botswana",
  "Brazil",
  "Brunei",
  "Bulgaria",
  "Burkina Faso",
  "Burundi",
  "Cabo Verde",
  "Cambodia",
  "Cameroon",
  "Canada",
  "Central African Republic",
  "Chad",
  "Chile",
  "China",
  "Colombia",
  "Comoros",
  "Republic of the Congo",
  "Costa Rica",
  "Côte d'Ivoire",
  "Croatia",
  "Cuba",
  "Cyprus",
  "Czechia",
  "Democratic Republic of the Congo",
  "Denmark",
  "Djibouti",
  "Dominica",
  "Dominican Republic",
  "Ecuador",
  "Egypt",
  "El Salvador",
  "Equatorial Guinea",
  "Eritrea",
  "Estonia",
  "Eswatini",
  "Ethiopia",
  "Fiji",
  "Finland",
  "France",
  "Gabon",
  "Gambia",
  "Georgia",
  "Germany",
  "Ghana",
  "Greece",
  "Grenada",
  "Guatemala",
  "Guinea",
  "Guinea-Bissau",
  "Guyana",
  "Haiti",
  "Honduras",
  "Hungary",
  "Iceland",
  "India",
  "Indonesia",
  "Iran",
  "Iraq",
  "Ireland",
  "Israel",
  "Italy",
  "Jamaica",
  "Japan",
  "Jordan",
  "Kazakhstan",
  "Kenya",
  "Kiribati",
  "Kuwait",
  "Kyrgyzstan",
  "Laos",
  "Latvia",
  "Lebanon",
  "Lesotho",
  "Liberia",
  "Libya",
  "Liechtenstein",
  "Lithuania",
  "Luxembourg",
  "Madagascar",
  "Malawi",
  "Malaysia",
  "Maldives",
  "Mali",
  "Malta",
  "Marshall Islands",
  "Mauritania",
  "Mauritius",
  "Mexico",
  "Micronesia",
  "Moldova",
  "Monaco",
  "Mongolia",
  "Montenegro",
  "Morocco",
  "Mozambique",
  "Myanmar",
  "Namibia",
  "Nauru",
  "Nepal",
  "Netherlands",
  "New Zealand",
  "Nicaragua",
  "Niger",
  "Nigeria",
  "North Korea",
  "North Macedonia",
  "Norway",
  "Oman",
  "Pakistan",
  "Palau",
  "Palestine",
  "Panama",
  "Papua New Guinea",
  "Paraguay",
  "Peru",
  "Philippines",
  "Poland",
  "Portugal",
  "Qatar",
  "Romania",
  "Russia",
  "Rwanda",
  "Saint Kitts and Nevis",
  "Saint Lucia",
  "Saint Vincent and the Grenadines",
  "Samoa",
  "San Marino",
  "Sao Tome and Principe",
  "Saudi Arabia",
  "Senegal",
  "Serbia",
  "Seychelles",
  "Sierra Leone",
  "Singapore",
  "Slovakia",
  "Slovenia",
  "Solomon Islands",
  "Somalia",
  "South Africa",
  "South Korea",
  "South Sudan",
  "Spain",
  "Sri Lanka",
  "Sudan",
  "Suriname",
  "Sweden",
  "Switzerland",
  "Syria",
  "Taiwan",
  "Tajikistan",
  "Tanzania",
  "Thailand",
  "Timor-Leste",
  "Togo",
  "Tonga",
  "Trinidad and Tobago",
  "Tunisia",
  "Türkiye",
  "Turkmenistan",
  "Tuvalu",
  "Uganda",
  "Ukraine",
  "United Arab Emirates",
  "United Kingdom",
  "United States",
  "Uruguay",
  "Uzbekistan",
  "Vanuatu",
  "Vatican City",
  "Venezuela",
  "Vietnam",
  "Yemen",
  "Zambia",
  "Zimbabwe",
  "Kosovo"
];
function splitStoredPhone(value: string, fallbackCode: string) {
  const storedValue = String(value || "").trim();
  const codes = [...new Set(callingCodes.map(([, , code]) => code))].sort(
    (first, second) => second.length - first.length,
  );
  const code = codes.find(
    (candidate) =>
      storedValue.startsWith(candidate) && storedValue.length > candidate.length,
  );
  return code
    ? { code, number: storedValue.slice(code.length).trim() }
    : { code: fallbackCode, number: storedValue };
}
function combinePhoneNumberWithCode(countryCode: unknown, phoneNumber: unknown) {
  const number = String(phoneNumber || "").trim();
  if (!number) return "";
  if (number.startsWith("+")) return number.replace(/\s+/g, " ");
  return [String(countryCode || "").trim(), number].filter(Boolean).join(" ");
}
function PhoneField({
  defaultValue = "",
  defaultCode = "+32",
  required = false,
  label = "Phone number",
  name = "phone",
  countryCodeName = "phone_country_code",
}: {
  defaultValue?: string;
  defaultCode?: string;
  required?: boolean;
  label?: string;
  name?: string;
  countryCodeName?: string;
}) {
  const initial = splitStoredPhone(defaultValue, defaultCode);
  return (
    <label className="portal-field">
      <span>
        {label}
        {required && (
          <i className="required-mark" aria-hidden="true">
            *
          </i>
        )}
      </span>
      <span className="phone-field">
        <select
          name={countryCodeName}
          defaultValue={initial.code}
          aria-label="Country calling code"
        >
          {callingCodes.map(([country, label, code]) => (
            <option key={country} value={code}>
              {label} {code}
            </option>
          ))}
        </select>
        <input
          name={name}
          type="tel"
          defaultValue={initial.number}
          required={required}
          inputMode="tel"
          placeholder="Phone number"
        />
      </span>
    </label>
  );
}
function TeamCountryField({ defaultValue = "" }: { defaultValue?: string }) {
  const options = (defaultValue && !teamCountryOptions.includes(defaultValue)
    ? [defaultValue, ...teamCountryOptions]
    : teamCountryOptions
  ).sort((first, second) => first.localeCompare(second));
  return (
    <Field
      label="Country"
      name="address_country"
      defaultValue={defaultValue}
      required
      children={
        <select name="address_country" defaultValue={defaultValue} required>
          <option value="">Select a country</option>
          {options.map((country) => (
            <option key={country} value={country}>{country}</option>
          ))}
        </select>
      }
    />
  );
}
function VisibilityField({
  label,
  name,
  defaultValue = 1,
  onLabel = "Visible",
  offLabel = "Hidden",
  checked: controlledChecked,
  onValueChange,
}: {
  label: string;
  name: string;
  defaultValue?: number;
  onLabel?: string;
  offLabel?: string;
  checked?: boolean;
  onValueChange?: (checked: boolean) => void;
}) {
  const [localChecked, setLocalChecked] = useState(Number(defaultValue) !== 0);
  const checked = controlledChecked ?? localChecked;
  return (
    <label className="visibility-switch">
      <span>
        <b>{label}</b>
        <small>{checked ? onLabel : offLabel}</small>
      </span>
      <input type="hidden" name={name} value={checked ? "1" : "0"} />
      <button
        type="button"
        className="settings-switch"
        role="switch"
        aria-checked={checked}
        aria-label={`${label}: ${checked ? onLabel : offLabel}`}
        onClick={() => {
          const next = !checked;
          if (controlledChecked === undefined) setLocalChecked(next);
          onValueChange?.(next);
        }}
      >
        <span aria-hidden="true" />
      </button>
    </label>
  );
}
function FormButtons({
  busy,
  onCancel,
}: {
  busy: boolean;
  onCancel: () => void;
}) {
  return (
    <div className="form-actions">
      <button type="button" className="btn" onClick={onCancel}>
        Cancel
      </button>
      <button
        className="btn primary"
        disabled={busy}
        aria-busy={busy}
        onClick={(event) => {
          const button = event.currentTarget;
          const form = button.form;
          if (form && !form.checkValidity()) return;
          if (
            button.dataset.submitting === "true" ||
            form?.dataset.submitting === "true"
          ) {
            event.preventDefault();
            return;
          }
          if (form) form.dataset.submitting = "true";
          window.setTimeout(() => {
            if (!button.isConnected) return;
            button.dataset.submitting = "true";
            button.disabled = true;
            button.setAttribute("aria-busy", "true");
            button.textContent = "Saving…";
          }, 0);
        }}
      >
        {busy ? "Saving…" : "Save"}
      </button>
    </div>
  );
}
function Empty({ text }: { text: string }) {
  return (
    <div className="portal-empty">
      <ClipboardList />
      <b>{text}</b>
      <span>Use the action above to add the first item.</span>
    </div>
  );
}
function Badge({ children }: { children: ReactNode }) {
  const state =
    String(children).toLowerCase() === "public"
      ? "published"
      : String(children).toLowerCase();
  return <span className={`portal-badge ${state}`}>{children}</span>;
}
function TeamMark({ team }: { team?: Row }) {
  if (team?.logo)
    return (
      <span className="portal-mark logo">
        <img src={team.logo} alt="" />
      </span>
    );
  return (
    <span
      className="portal-mark"
      style={{ background: team?.color || "#64748b" }}
    >
      {(team?.name || "?")
        .split(" ")
        .map((x: string) => x[0])
        .join("")
        .slice(0, 2)}
    </span>
  );
}
function Confirm({
  title,
  text,
  onConfirm,
  passwordInput = false,
  confirmLabel,
  warningText,
  children,
}: {
  title: string;
  text: string;
  onConfirm: (password?: string) => Promise<void> | void;
  passwordInput?: boolean;
  confirmLabel?: string;
  warningText?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [password, setPassword] = useState("");

  const close = () => {
    if (!busy) {
      setPassword("");
      setOpen(false);
    }
  };

  return (
    <>
      <span
        className="confirm-trigger"
        onClick={(event) => {
          event.stopPropagation();
          setOpen(true);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            event.stopPropagation();
            setOpen(true);
          }
        }}
        role="presentation"
      >
        {children}
      </span>
      <Dialog open={open} onOpenChange={(nextOpen) => !busy && setOpen(nextOpen)}>
        <DialogContent
          className="portal-dialog confirm-dialog"
          showCloseButton={!busy}
          centerInOverlay
        >
          <DialogHeader className="modal-header confirm-header">
            {!passwordInput && (
              <div className="confirm-icon" aria-hidden="true">
                <CircleAlert />
              </div>
            )}
            <DialogTitle>{title}</DialogTitle>
          </DialogHeader>
          <div className="confirm-content">
            <p>{text}</p>
            {!passwordInput && (
              <span className="confirm-warning-note">
                {warningText || "This action cannot be undone."}
              </span>
            )}
            {passwordInput && (
              <Field
                label="Admin password"
                name="reset-password"
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                autoComplete="current-password"
              />
            )}
          </div>
          <div className="confirm-footer">
            <div className="confirm-actions">
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={close}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn danger"
                disabled={busy || (passwordInput && !password)}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await onConfirm(passwordInput ? password : undefined);
                    setPassword("");
                    setOpen(false);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {busy
                  ? confirmLabel?.toLowerCase().startsWith("delete")
                    ? "Deleting…"
                    : confirmLabel
                      ? "Confirming…"
                      : passwordInput
                        ? "Resetting securely…"
                        : "Deleting…"
                  : confirmLabel || (passwordInput ? "Reset securely" : "Delete")}
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

function teamSetupPendingKey(accountEmail: string) {
  const normalizedEmail = accountEmail.trim().toLowerCase();
  return normalizedEmail
    ? `team-info-wizard-pending:${encodeURIComponent(normalizedEmail)}`
    : "";
}

function hasRequiredTeamSetupDetails(team: Row | null | undefined) {
  const expectedDelegation = Number(team?.expected_delegation_size);
  return Boolean(
    String(team?.name || "").trim() &&
    String(team?.address_country || "").trim() &&
    String(team?.contact_person || "").trim() &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(team?.contact_email || "").trim()) &&
    String(team?.logo || "").trim() &&
    Number.isInteger(expectedDelegation) &&
    expectedDelegation >= 1 &&
    expectedDelegation <= 16
  );
}

export default function PortalApp({ role }: { role: Role }) {
  const router = useRouter();
  const items = nav[role],
    // Start on the first page so the server and first client render match; the
    // saved page is restored after hydration (see effect below).
    [active, setActive] = useState<string>(items[0][0]),
    [menu, setMenu] = useState(false),
    [user, setUser] = useState<Row | null>(null),
    [tournamentYear, setTournamentYear] = useState(new Date().getFullYear()),
    [refresh, setRefresh] = useState(0),
    [refreshing, setRefreshing] = useState(false),
    [unread, setUnread] = useState(0),
    [teamSetupPending, setTeamSetupPending] = useState(role === "team"),
    [teamSetupChecking, setTeamSetupChecking] = useState(role === "team"),
    previousUnread = useRef<number | null>(null);
  const reload = () => setRefresh((x) => x + 1);
  const updateTeamSetupStatus = useCallback((pending: boolean, checking: boolean) => {
    setTeamSetupPending(pending);
    setTeamSetupChecking(checking);
  }, []);
  const refreshAll = () => {
    if (refreshing) return;
    setRefreshing(true);
    reload();
    window.setTimeout(() => setRefreshing(false), 700);
  };
  const navigate = (page: string) => {
    if (!items.some((item) => item[0] === page)) return;
    const pendingKey = role === "team" && user?.email ? teamSetupPendingKey(user.email) : "";
    const pageToOpen = pendingKey && localStorage.getItem(pendingKey) === "true" ? "info" : page;
    setActive(pageToOpen);
    localStorage.setItem(`phb_active_page_${role}`, pageToOpen);
  };
  useEffect(() => {
    let storedUser: Row | null = null;
    try {
      storedUser = JSON.parse(localStorage.getItem("phb_user") || "null");
    } catch {}
    const pendingKey = role === "team" ? teamSetupPendingKey(String(storedUser?.email || "")) : "";
    const setupRequested =
      role === "team" && new URLSearchParams(window.location.search).get("setup") === "1";
    if (setupRequested) {
      if (pendingKey) localStorage.setItem(pendingKey, "true");
      if (role === "team") setTeamSetupPending(true);
      setActive("info");
      localStorage.setItem(`phb_active_page_${role}`, "info");
      return;
    }
    if (pendingKey && localStorage.getItem(pendingKey) === "true") {
      if (role === "team") setTeamSetupPending(true);
      setActive("info");
      localStorage.setItem(`phb_active_page_${role}`, "info");
      return;
    }
    const saved = localStorage.getItem(`phb_active_page_${role}`);
    if (saved && items.some((item) => item[0] === saved)) setActive(saved);
  }, [role]);
  useEffect(() => {
    const raw = localStorage.getItem("phb_user");
    if (!raw) {
      router.replace("/login");
      return;
    }
    const cached = JSON.parse(raw);
    if (String(cached.role).toLowerCase() !== role) {
      router.replace(
        cached.role === "ADMIN"
          ? "/admin"
          : cached.role === "TEAM"
            ? "/my-team"
            : cached.role === "REFEREE"
              ? "/referee"
              : "/scoreboard",
      );
      return;
    }
    setUser(cached);
    api("/auth/me")
      .then(setUser)
      .catch((e: any) => {
        if (e.message === "Unauthorized") {
          localStorage.removeItem("phb_user");
          router.replace("/login");
        } else {
          setUser(cached);
        }
      });
  }, [role, router]);
  useEffect(() => {
    // Public endpoint: /tournaments is admin/scoreboard-only, so team and referee
    // portals always fell back to the current year.
    api("/public-data")
      .then((data) => {
        const rows: Row[] = Array.isArray(data?.tournaments) ? data.tournaments : [];
        const active = rows.find((row: Row) => row.active) || rows[0],
          year = Number(String(active?.start_date || "").slice(0, 4));
        if (year) setTournamentYear(year);
      })
      .catch(() => {});
  }, [refresh]);
  useEffect(() => {
    if (!user) return;
    let stopped = false;
    const check = async () => {
      if (document.hidden) return;
      try {
        const rows = await api("/messages"),
          count = rows.filter(
            (m: Row) => m.recipient_user_id === user.id && !m.read_at,
          ).length;
        if (!stopped) {
          if (previousUnread.current !== null && count > previousUnread.current)
            toast.info("You received a new message", {
              action: { label: "Open", onClick: () => navigate("messages") },
            });
          previousUnread.current = count;
          setUnread(count);
        }
      } catch {}
    };
    check();
    const timer = setInterval(check, 5000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [user?.id]);
  if (!user) return null;
  return (
    <div className={`portal ${role === "team" && teamSetupPending && !teamSetupChecking ? "team-setup-incomplete" : ""}`}>
      <header>
        <Link className="brand" href="/">
          <img src="/PFB_Logo_Pink.svg" alt="Powerchair Floorball Battle logo" />
          <span>
            PCF <b>BATTLE</b>
          </span>
        </Link>
        <div className="head-actions">
          <ThemeToggle />
          {!(role === "team" && teamSetupPending && !teamSetupChecking) && (
            <button
              className="icon mobile"
              aria-label="Open menu"
              onClick={() => setMenu(!menu)}
            >
              <Menu />
            </button>
          )}
          <span className="portal-user">
            <b>{user.name}</b>
            <small>{role} portal</small>
          </span>
          <span className="user">
            {user.name
              ?.split(" ")
              .map((x: string) => x[0])
              .join("")
              .slice(0, 2)}
          </span>
        </div>
      </header>
      <aside className={`sidebar ${menu ? "open" : ""}`}>
        <b>{role.toUpperCase()} PORTAL</b>
        <nav>
          {items.map(([id, label, Icon]) => (
            <button
              className={active === id ? "active" : ""}
              key={id}
              onClick={() => {
                navigate(id);
                setMenu(false);
              }}
            >
              <Icon />
              <span>{label}</span>
              {id === "messages" && unread > 0 ? (
                <em
                  className="nav-notification"
                  aria-label={`${unread} unread messages`}
                >
                  {unread > 99 ? "99+" : unread}
                </em>
              ) : null}
            </button>
          ))}
        </nav>
        <button
          onClick={async () => {
            await api("/auth/logout", { method: "POST" }).catch(() => {});
            localStorage.removeItem("phb_user");
            router.replace("/login");
          }}
        >
          <LogOut /> Log out
        </button>
      </aside>
      <main className="workspace">
        <div className="workspacehead">
          <div>
            <span>PCF BATTLE {tournamentYear}</span>
            <h1>
              {role === "team" && teamSetupChecking
                ? "Checking team setup…"
                : role === "team" && teamSetupPending
                  ? "Onboarding"
                  : items.find((x) => x[0] === active)?.[1]}
            </h1>
          </div>
          <button
            className="btn"
            onClick={refreshAll}
            disabled={refreshing}
            aria-busy={refreshing}
          >
            <RefreshCw className={refreshing ? "spin" : undefined} />{" "}
            {refreshing ? "Refreshing…" : "Refresh"}
          </button>
        </div>
        {role === "admin" ? (
          <Admin
            active={active}
            refresh={refresh}
            reload={reload}
            onOpenGameControl={() => navigate("control")}
            onNavigate={navigate}
          />
        ) : role === "team" ? (
          <Team
            active={active}
            refresh={refresh}
            accountEmail={user?.email || ""}
            onNavigate={navigate}
            reload={reload}
            onSetupStatusChange={updateTeamSetupStatus}
          />
        ) : role === "referee" ? (
          <Referee active={active} refresh={refresh} />
        ) : (
          <ScoreboardControl refresh={refresh} />
        )}
      </main>
      <Toaster richColors />
    </div>
  );
}

function useData<T = Row[]>(path: string, refresh = 0, poll = false) {
  const [data, setData] = useState<T>([] as unknown as T),
    [loading, setLoading] = useState(true),
    [error, setError] = useState("");
  const requestId = useRef(0), abortRef = useRef<AbortController | null>(null);
  const load = useCallback(
    () => {
      const currentRequest = ++requestId.current;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setLoading(true);
      return api(path, { signal: controller.signal })
        .then((value) => {
          if (currentRequest !== requestId.current) return;
          setData(value);
          setError("");
        })
        .catch((e: unknown) => {
          // Aborting an obsolete request is expected when navigation, refresh,
          // polling, or a newer request replaces it. It is not a user-facing error.
          if (currentRequest !== requestId.current || isAbortError(e)) return;
          const message = e instanceof Error ? e.message : String(e);
          setError(message);
          toast.error(message);
        })
        .finally(() => {
          if (currentRequest === requestId.current) setLoading(false);
        });
    },
    [path],
  );
  useEffect(() => {
    load();
    const t = poll
      ? setInterval(() => {
          if (!document.hidden) load();
        }, 10000)
      : undefined;
    return () => {
      if (t) clearInterval(t);
      abortRef.current?.abort();
    };
  }, [load, refresh, poll]);
  return { data, loading, error, load };
}

function Admin({
  active,
  refresh,
  reload,
  onOpenGameControl,
  onNavigate,
}: {
  active: string;
  refresh: number;
  reload: () => void;
  onOpenGameControl: () => void;
  onNavigate: (page: string) => void;
}) {
  if (active === "dashboard") return <Dashboard refresh={refresh} onNavigate={onNavigate} />;
  if (active === "operations")
    return (
      <OperationsHub refresh={refresh} onOpenGameControl={onOpenGameControl} />
    );
  if (active === "messages") return <ChatPanel refresh={refresh} />;
  if (active === "contacts") return <ContactsPanel refresh={refresh} admin />;
  if (active === "teams") return <TeamsAdminV2 refresh={refresh} />;
  if (active === "tournament") return <TournamentManager refresh={refresh} />;
  if (active === "matches") return <MatchesAdmin refresh={refresh} />;
  if (active === "control") return <ScoreboardControl refresh={refresh} />;
  if (active === "delegation") return <Delegation refresh={refresh} admin />;
  if (active === "confirmations")
    return <ConfirmationsOverview refresh={refresh} />;
  if (active === "mvp") return <MvpVoting refresh={refresh} admin />;
  if (active === "rooms") return <RoomsPanelV2 refresh={refresh} admin />;
  if (active === "invites") return <Invites refresh={refresh} />;
  if (active === "costs") return <AdminFinanceSimple refresh={refresh} />;
  if (active === "sponsors") return <SponsorPanel refresh={refresh} />;
  if (active === "links") return <ResourcePanel refresh={refresh} />;
  if (active === "users") return <UsersPanel refresh={refresh} />;
  return <SettingsPanel reload={reload} />;
}

function ConfirmationsOverview({ refresh }: { refresh: number }) {
  const reviews = useData("/team-reviews", refresh),
    [busy, setBusy] = useState<string | null>(null),
    [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  async function reviewAction(
    teamId: string,
    action: "approve" | "request_changes" | "withdraw",
  ) {
    setBusy(`${teamId}:${action}`);
    try {
      await api("/team-review/admin", {
        method: "POST",
        body: JSON.stringify({
          team_id: teamId,
          action,
          message:
            action === "request_changes"
              ? "Please review the submitted information and correct the highlighted items."
              : undefined,
        }),
      });
      toast.success(
        action === "approve"
          ? "Costs approved and payment opened"
          : action === "withdraw"
            ? "Team review withdrawn"
            : "Changes requested",
      );
      reviews.load();
    } catch (error: unknown) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(null);
    }
  }
  return (
    <>
      <AdminOnboardingOverview refresh={refresh} />
      <section className="panel confirmations-overview">
        <div className="panelhead">
          <div>
            <h3>Registration Review</h3>
            <small>
              Review the complete team submission before opening payment.
            </small>
          </div>
        </div>
        <div className="confirmation-list">
          {reviews.data.map((team: Row) => {
            const isCollapsed = collapsed[team.id] ?? true;
            return (
              <article
                className={`confirmation-team${isCollapsed ? " is-collapsed" : ""}`}
                key={team.id}
              >
                <div className="confirmation-team-heading">
                  <div>
                    <h4>{team.name}</h4>
                    <small>
                      {team.review_status === "awaiting_admin"
                        ? `Submitted ${fmtDate(team.team_reviewed_at)}`
                        : team.review_status === "approved_payment_open"
                          ? `Approved ${fmtDate(team.admin_reviewed_at)}`
                          : team.review_message || "No review submitted yet"}
                    </small>
                  </div>
                  <button
                    type="button"
                    className="btn small"
                    aria-expanded={!isCollapsed}
                    onClick={() =>
                      setCollapsed((current) => ({
                        ...current,
                        [team.id]: !isCollapsed,
                      }))
                    }
                  >
                    {isCollapsed ? "Expand review" : "Collapse review"}
                  </button>
                </div>
                {!isCollapsed && (
                  <>
                    <div>
                      {team.review_snapshot && (
                        <AdminReviewSnapshot snapshot={team.review_snapshot} />
                      )}
                    </div>
                    <div className="confirmation-control">
                      <span
                        className={`status-pill ${team.review_status === "approved_payment_open" ? "confirmed" : team.review_status === "awaiting_admin" ? "pending" : "neutral"}`}
                      >
                        {team.review_status === "awaiting_admin"
                          ? "Awaiting Registration Review"
                          : team.review_status === "approved_payment_open"
                            ? "Registration approved"
                            : team.review_status === "changes_requested"
                              ? "Changes requested"
                              : "Information incomplete"}
                      </span>
                      {team.review_status === "awaiting_admin" && (
                        <>
                          <button
                            className="btn"
                            disabled={busy === `${team.id}:request_changes`}
                            onClick={() =>
                              reviewAction(team.id, "request_changes")
                            }
                          >
                            Request changes
                          </button>
                          <Confirm
                            title="Withdraw team confirmation?"
                            text="This returns the team to Information incomplete so they can correct and resubmit their review. Payment will remain locked."
                            onConfirm={() => reviewAction(team.id, "withdraw")}
                          >
                            <button
                              className="btn"
                              disabled={busy === `${team.id}:withdraw`}
                            >
                              Withdraw confirmation
                            </button>
                          </Confirm>
                          <button
                            className="btn primary"
                            disabled={busy === `${team.id}:approve`}
                            onClick={() => reviewAction(team.id, "approve")}
                          >
                            Approve Registration
                          </button>
                        </>
                      )}
                    </div>
                  </>
                )}
              </article>
            );
          })}
        </div>
      </section>
    </>
  );
}

const ONBOARDING_STAGE_GROUPS = [
  { key: "setup", label: "Team setup", keys: ["setup"] },
  { key: "roster", label: "Delegation & rooms", keys: ["delegation", "rooms"] },
  {
    key: "confirmation",
    label: "Team Confirmation",
    keys: ["review", "confirmation", "registration_review"],
  },
  { key: "deposit", label: "Fixed deposit", keys: ["deposit"] },
  { key: "final-list", label: "Final Delegation List", keys: ["final_delegation_list"] },
  { key: "payments", label: "Final payment", keys: ["remaining_balance"] },
  { key: "assistant-details", label: "Assistant details", keys: ["assistant_details"] },
  { key: "preparation", label: "Final preparation", keys: ["preparation"] },
  { key: "ready", label: "Tournament Ready", keys: ["ready"] },
];
function groupOnboardingStages(stages: Row[]) {
  return ONBOARDING_STAGE_GROUPS.map((group) => {
    const items = group.keys
      .map((key) => stages.find((stage: Row) => stage.key === key))
      .filter(Boolean) as Row[];
    const done = items.length === group.keys.length && items.every((stage) => stage.done);
    return {
      ...group,
      done,
      state: done
        ? "completed"
        : items.some((stage) => stage.state === "current")
          ? "current"
          : "upcoming",
    };
  });
}
function AdminOnboardingOverview({ refresh }: { refresh: number }) {
  const onboarding = useData<Row[]>("/team-onboardings", refresh);
  return (
    <section className="panel admin-onboarding-overview">
      <div className="panelhead">
        <div>
          <span className="eyebrow">Tournament lifecycle</span>
          <h3>Team onboarding</h3>
          <small>
            Team setup → Delegation & rooms → Final confirmation →
            Payments → Final preparation → Tournament Ready
          </small>
        </div>
      </div>
      <div className="admin-onboarding-list">
        {onboarding.data.map((item: Row) => {
          const groupedStages = groupOnboardingStages(item.stages || []);
          return (
          <article key={item.team.id} className="admin-onboarding-team">
            <div className="admin-onboarding-team-name">
              <TeamMark team={item.team} />
              <div>
                <b>{item.team.name}</b>
                <small>{item.action}</small>
              </div>
            </div>
            <div className="admin-onboarding-stages">
              {groupedStages.map((stage: Row) => (
                <span
                  className={
                    stage.done
                      ? "done"
                      : stage.state === "current"
                        ? "current"
                        : "upcoming"
                  }
                  key={stage.key}
                >
                  <i>{stage.done ? "✓" : "·"}</i>
                  {stage.label}
                </span>
              ))}
            </div>
            <div className="admin-onboarding-status">
              <b>{item.current}</b>
              <small>
                {item.payment?.deposit
                  ? `Deposit ${fmtMoney(item.payment.deposit)} · paid ${fmtMoney(item.payment.paid)}`
                  : "No payment opened"}
              </small>
            </div>
          </article>
          );
        })}
        {!onboarding.loading && !onboarding.data.length && (
          <Empty text="No teams found" />
        )}
      </div>
    </section>
  );
}

function AdminReviewSnapshot({
  snapshot,
  teamId,
  canReopen = true,
}: {
  snapshot: string;
  teamId?: string;
  canReopen?: boolean;
}) {
  let data: Row = {};
  try {
    data = JSON.parse(snapshot);
  } catch {
    return (
      <p className="formerror">Submitted review could not be displayed.</p>
    );
  }
  const pricing = data.pricing || {},
    members = data.members || [],
    rooms = data.rooms || [],
    reopenTeamId = teamId || data.team?.id;
  async function reopen() {
    if (!reopenTeamId) return;
    try {
      await api("/team-review/admin", {
        method: "POST",
        body: JSON.stringify({ team_id: reopenTeamId, action: "reopen" }),
      });
      toast.success("Review reopened for the team");
      window.location.reload();
    } catch (error: unknown) {
      toast.error(errorMessage(error));
    }
  }
  return (
    <div className="admin-review-summary team-review-look">
      <section className="review-card">
        <div className="review-card-heading">
          <div>
            <span className="review-number">1</span>
            <div>
              <h3>Team information</h3>
              <small>Used for communication and billing</small>
            </div>
          </div>
          {canReopen && (
            <Confirm
              title="Reopen this review?"
              text="The team will return to Information incomplete. Any unpaid deposit request will be cancelled and the team must confirm again."
              onConfirm={reopen}
            >
              <button className="btn" type="button">
                Reopen review
              </button>
            </Confirm>
          )}
        </div>
        <div className="review-detail-grid">
          <span>
            <small>Team</small>
            <b>{data.team?.name || "Not provided"}</b>
          </span>
          <span>
            <small>Contact</small>
            <b>{data.team?.contact_person || "Not provided"}</b>
          </span>
          <span className="wide">
            <small>Billing address</small>
            <b>{data.team?.address || "Not provided"}</b>
          </span>
        </div>
      </section>
      <section className="review-card">
        <div className="review-card-heading">
          <div>
            <span className="review-number">2</span>
            <div>
              <h3>Delegation</h3>
              <small>
                {members.length} payable members ·{" "}
                {
                  members.filter(
                    (member: Row) => member.member_type === "PLAYER",
                  ).length
                }{" "}
                players
              </small>
            </div>
          </div>
        </div>
        <div className="review-member-list">
          {members.map((member: Row) => (
            <div key={member.id}>
              <span className="member-avatar">
                {String(member.name || "")
                  .split(" ")
                  .map((part: string) => part[0])
                  .join("")
                  .slice(0, 2)}
              </span>
              <span>
                <b>{member.name}</b>
                <small>
                  {member.member_type === "PLAYER"
                    ? `Player · #${member.number || "—"} · ${member.player_role || "—"} · ${member.classification_points ?? "—"} points`
                    : member.staff_role || member.member_type}
                </small>
              </span>
            </div>
          ))}
        </div>
      </section>
      <section className="review-card">
        <div className="review-card-heading">
          <div>
            <span className="review-number">3</span>
            <div>
              <h3>Rooms & supplements</h3>
              <small>Every delegation member must have a room</small>
            </div>
          </div>
        </div>
        <div className="review-room-list">
          {rooms.map((room: Row) => (
            <div key={room.id}>
              <span>
                <b>Room {room.number}</b>
                <small>
                  {room.members.length} / {room.capacity} occupants
                </small>
              </span>
              <span>
                {room.members.map((member: Row) => member.name).join(", ") ||
                  "Empty"}
                {room.members.length === 1 && (
                  <small className="supplement">
                    Single-room supplement ·{" "}
                    {fmtMoney(pricing.singleSupplement || 0)}
                  </small>
                )}
              </span>
            </div>
          ))}
        </div>
      </section>
      <section className="review-card">
        <div className="review-card-heading">
          <div>
            <span className="review-number">4</span>
            <div>
              <h3>Billing information</h3>
              <small>Used for payment administration</small>
            </div>
          </div>
        </div>
        <div className="review-detail-grid">
          <span>
            <small>Organization</small>
            <b>{data.team?.name || "Not provided"}</b>
          </span>
          <span>
            <small>Billing contact</small>
            <b>{data.team?.contact_person || "Not provided"}</b>
          </span>
          <span className="wide">
            <small>Address</small>
            <b>{data.team?.address || "Not provided"}</b>
          </span>
        </div>
      </section>
      <section className="review-cost-card admin-review-cost-card">
        <div className="review-cost-heading">
          <span className="eyebrow">Approved calculation</span>
          <h3>Cost summary</h3>
        </div>
        <div className="cost-line">
          <span>
            {members.length} × {fmtMoney(pricing.unitPrice)} participation
          </span>
          <b>{fmtMoney(pricing.participantSubtotal)}</b>
        </div>
        <div className="cost-line">
          <span>
            {pricing.singleRoomCount || 0} ×{" "}
            {fmtMoney(pricing.singleSupplement)} single-room supplement
          </span>
          <b>{fmtMoney(pricing.accommodationSupplement)}</b>
        </div>
        <div className="cost-total">
          <span>Total participation cost</span>
          <strong>{fmtMoney(pricing.total)}</strong>
        </div>
        <div className="cost-schedule">
          <span>
            <small>Fixed deposit</small>
            <b>{fmtMoney(pricing.deposit)}</b>
          </span>
          <span>
            <small>
              Remaining after confirmed deposit payment
            </small>
            <b>{fmtMoney(pricing.balance)}</b>
          </span>
        </div>
      </section>
    </div>
  );
}

function TeamReview({
  refresh,
  onNavigate,
}: {
  refresh: number;
  onNavigate: (page: string) => void;
}) {
  const review = useData<Row>("/team-review", refresh),
    data = review.data || {},
    team = data.team || {},
    pricing = data.pricing || {},
    [checked, setChecked] = useState(false),
    [busy, setBusy] = useState(false);
  async function submit() {
    setBusy(true);
    try {
      await api("/team-review/confirm", {
        method: "POST",
        body: JSON.stringify({}),
      });
      toast.success("Information submitted for admin review");
      review.load();
    } catch (error: unknown) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  async function withdraw() {
    const reason = window.prompt("Why are you withdrawing this review?", "")?.trim();
    if (reason === undefined) return;
    setBusy(true);
    try {
      await api("/team-review/withdraw", {
        method: "POST",
        body: JSON.stringify({ reason }),
      });
      toast.success("Review withdrawn — you can update your information now");
      review.load();
    } catch (error: unknown) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  if (review.loading && !review.data)
    return <section className="panel">Loading review…</section>;
  const blocked = data.issues?.length > 0,
    status = team.review_status || "information_incomplete";
  return (
    <section className="review-page">
      <div className="review-hero panel">
        <div>
          <span className="eyebrow">Final team confirmation</span>
          <h2>Review & confirm</h2>
          <p>
            Check everything once before your information is sent to PCF BATTLE.
          </p>
        </div>
        <span
          className={`status-pill ${status === "approved_payment_open" ? "confirmed" : "pending"}`}
        >
          {status === "awaiting_admin"
            ? "Submitted for review"
            : status === "approved_payment_open"
              ? "Registration approved"
              : status === "changes_requested"
                ? "Changes requested"
                : "Ready to review"}
        </span>
      </div>
      {status === "information_incomplete" && team.review_message && (
        <div className="review-status-banner warning">
          <strong>Updated confirmation required</strong>
          <span>{team.review_message}</span>
        </div>
      )}
      {status === "awaiting_admin" && (
        <div className="review-status-banner success">
          <strong>Submitted for Registration Review</strong>
          <span>
            Your Team Confirmation is waiting for PCF BATTLE to review. Payment
            is still locked.
          </span>
          <Confirm
            title="Withdraw this confirmation?"
            text="The confirmation will return to Information incomplete. You can then add the missing information and submit it again."
            onConfirm={withdraw}
          >
            <button className="btn" disabled={busy} type="button">
              Withdraw & edit information
            </button>
          </Confirm>
        </div>
      )}
      {status === "approved_payment_open" && (
        <div className="review-status-banner success">
          <strong>Registration approved</strong>
          <span>
            Your Team Confirmation has been approved. Please continue to the
            Payments section to review your approved costs and complete payment.
          </span>
          <button
            className="btn primary"
            type="button"
            onClick={() => onNavigate("finance")}
          >
            Go to Payments
          </button>
        </div>
      )}
      {status === "changes_requested" && (
        <div className="review-status-banner warning">
          <strong>Changes requested</strong>
          <span>
            {team.review_message ||
              "Please check your information and submit the review again."}
          </span>
        </div>
      )}
      <div className="review-layout">
        <main className="review-sections">
          <section className="review-card">
            <div className="review-card-heading">
              <div>
                <span className="review-number">1</span>
                <div>
                  <h3>Team information</h3>
                  <small>Used for communication and billing</small>
                </div>
              </div>
              <button
                type="button"
                className="review-edit-button"
                onClick={() => onNavigate("info")}
              >
                Edit
              </button>
            </div>
            <div className="review-detail-grid">
              <span>
                <small>Team</small>
                <b>{team.name || "Not provided"}</b>
              </span>
              <span>
                <small>Contact</small>
                <b>{team.contact_person || "Not provided"}</b>
              </span>
              <span>
                <small>Billing address</small>
                <b>{team.address || "Not provided"}</b>
              </span>
            </div>
          </section>
          <section className="review-card">
            <div className="review-card-heading">
              <div>
                <span className="review-number">2</span>
                <div>
                  <h3>Delegation</h3>
                  <small>
                    {data.members?.length || 0} payable members ·{" "}
                    {data.members?.filter(
                      (m: Row) => m.member_type === "PLAYER",
                    ).length || 0}{" "}
                    players
                  </small>
                </div>
              </div>
              <button
                type="button"
                className="review-edit-button"
                onClick={() => onNavigate("delegation")}
              >
                Edit
              </button>
            </div>
            <div className="review-member-list">
              {(data.members || []).map((member: Row) => (
                <div key={member.id}>
                  <span className="member-avatar">
                    {member.name
                      .split(" ")
                      .map((x: string) => x[0])
                      .join("")
                      .slice(0, 2)}
                  </span>
                  <span>
                    <b>{member.name}</b>
                    <small>
                      {member.member_type === "PLAYER"
                        ? `Player · #${member.number || "—"} · ${member.player_role || "Missing role"} · ${member.classification_points ?? "Missing classification"} points`
                        : member.staff_role || member.member_type}
                    </small>
                  </span>
                </div>
              ))}
            </div>
          </section>
          <section className="review-card">
            <div className="review-card-heading">
              <div>
                <span className="review-number">3</span>
                <div>
                  <h3>Rooms & supplements</h3>
                  <small>Every delegation member must have a room</small>
                </div>
              </div>
              <button
                type="button"
                className="review-edit-button"
                onClick={() => onNavigate("rooms")}
              >
                Edit
              </button>
            </div>
            <div className="review-room-list">
              {(data.rooms || []).map((room: Row) => (
                <div key={room.id}>
                  <span>
                    <b>Room {room.number}</b>
                    <small>
                      {room.members.length} / {room.capacity} occupants
                    </small>
                  </span>
                  <span>
                    {room.members
                      .map((member: Row) => member.name)
                      .join(", ") || "Empty"}
                    {room.members.length === 1 && (
                      <small className="supplement">
                        Single-room supplement ·{" "}
                        {fmtMoney(pricing.singleSupplement)}
                      </small>
                    )}
                  </span>
                </div>
              ))}
            </div>
            {data.unassigned?.length > 0 && (
              <div className="review-inline-warning">
                ⚠ {data.unassigned.length} member(s) have no room assignment.
              </div>
            )}
          </section>
          <section className="review-card">
            <div className="review-card-heading">
              <div>
                <span className="review-number">4</span>
                <div>
                  <h3>Billing information</h3>
                  <small>Used on the invoice</small>
                </div>
              </div>
              <button
                type="button"
                className="review-edit-button"
                onClick={() => onNavigate("info")}
              >
                Edit
              </button>
            </div>
            <div className="review-detail-grid">
              <span>
                <small>Organization</small>
                <b>{team.name || "Not provided"}</b>
              </span>
              <span>
                <small>Billing contact</small>
                <b>{team.contact_person || "Not provided"}</b>
              </span>
              <span className="wide">
                <small>Address</small>
                <b>{team.address || "Not provided"}</b>
              </span>
            </div>
          </section>
        </main>
        <aside className="review-cost-card">
          <div className="review-cost-heading">
            <span className="eyebrow">Your calculation</span>
            <h3>Cost summary</h3>
          </div>
          <div className="cost-line">
            <span>
              {data.members?.length || 0} × {fmtMoney(pricing.unitPrice)}{" "}
              participation
            </span>
            <b>{fmtMoney(pricing.participantSubtotal)}</b>
          </div>
          <div className="cost-line">
            <span>
              {pricing.singleRoomCount || 0} ×{" "}
              {fmtMoney(pricing.singleSupplement)} single-room supplement
            </span>
            <b>{fmtMoney(pricing.accommodationSupplement)}</b>
          </div>
          <div className="cost-total">
            <span>Total participation cost</span>
            <strong>{fmtMoney(pricing.total)}</strong>
          </div>
          <div className="cost-schedule">
            <span>
              <small>Fixed deposit</small>
              <b>{fmtMoney(pricing.deposit)}</b>
            </span>
            <span>
              <small>
                Remaining after confirmed deposit payment
              </small>
              <b>{fmtMoney(pricing.balance)}</b>
            </span>
          </div>
          <small className="cost-note">
            Payment becomes available only after Admin approves this review.
          </small>
        </aside>
      </div>
      {blocked && (
        <div className="review-status-banner warning">
          <strong>Action required</strong>
          <div>
            {data.issues.map((issue: string) => (
              <span key={issue}>• {issue}</span>
            ))}
          </div>
        </div>
      )}
      {status !== "approved_payment_open" && status !== "awaiting_admin" && (
        <div className="review-submit panel">
          <label>
            <input
              type="checkbox"
              checked={checked}
              onChange={(event) => setChecked(event.target.checked)}
            />
            <span>
              <b>I confirm that everything is correct</b>
              <small>
                I reviewed the delegation, rooms, billing information and
                calculated costs.
              </small>
            </span>
          </label>
          <Confirm
            title="Submit Team Confirmation?"
            text="Your Team Confirmation will be sent to Registration Review. Once PCF BATTLE approves it, please continue to the Payments section to complete your payment."
            confirmLabel="Confirm"
            warningText="You can withdraw this confirmation while it is awaiting review."
            onConfirm={submit}
          >
            <button
              className="btn primary"
              disabled={!checked || blocked || busy}
            >
              {busy ? "Submitting…" : "Confirm Team Information"}
            </button>
          </Confirm>
        </div>
      )}
    </section>
  );
}

function Dashboard({
  refresh,
  onNavigate,
}: {
  refresh: number;
  onNavigate: (page: string) => void;
}) {
  const stats = useData<Row>("/stats", refresh),
    teams = useData<Row[]>("/teams", refresh),
    finance = useData<Row>("/finance", refresh),
    onboarding = useData<Row[]>("/team-onboardings", refresh);
  const invoices = getInvoiceBalances(finance.data as Row);
  const unpaidInvoices = invoices.filter((invoice: Row) => invoice.remaining > 0.009);
  const overdueInvoices = unpaidInvoices.filter(isInvoiceOverdue);
  const outstandingTotal = unpaidInvoices.reduce((sum: number, invoice: Row) => sum + invoice.remaining, 0);
  const overdueTotal = overdueInvoices.reduce((sum: number, invoice: Row) => sum + invoice.remaining, 0);
  const nextDue = unpaidInvoices.filter((invoice: Row) => invoice.due_at).sort((a: Row, b: Row) => String(a.due_at).localeCompare(String(b.due_at)))[0];
  const awaitingReview = teams.data.filter((team: Row) => team.review_status === "awaiting_admin");
  const readinessRows = onboarding.data || [];
  const readyCount = readinessRows.filter((item: Row) => Boolean(item.stages?.find((stage: Row) => stage.key === "ready")?.done)).length;
  const teamNames = awaitingReview.slice(0, 3).map((team: Row) => team.name).join(", ");
  const extraReviewCount = Math.max(0, awaitingReview.length - 3);
  const reviewGrammar = awaitingReview.length === 1 ? "team confirmation is" : "team confirmations are";
  const actionItems = [
    {
      id: "review",
      title: "Registration review",
      value: teams.loading ? "—" : String(awaitingReview.length),
      status: teams.loading ? "Loading" : awaitingReview.length ? "Awaiting review" : "Up to date",
      detail: teams.loading
        ? "Checking for team confirmations that need approval."
        : awaitingReview.length
          ? `${awaitingReview.length} ${reviewGrammar} waiting for approval${teamNames ? `: ${teamNames}` : ""}${extraReviewCount ? ` and ${extraReviewCount} more` : ""}.`
          : "No team confirmations are waiting for approval.",
      button: "Open Registration Review",
      page: "confirmations",
      icon: ClipboardCheck,
      tone: awaitingReview.length ? "has-attention" : "is-clear",
    },
    {
      id: "finance",
      title: "Outstanding invoices",
      value: finance.loading ? "—" : String(unpaidInvoices.length),
      status: finance.loading ? "Loading" : overdueInvoices.length ? `${overdueInvoices.length} overdue` : unpaidInvoices.length ? "Payment due" : "Up to date",
      detail: finance.loading
        ? "Checking invoice balances and due dates."
        : overdueInvoices.length
          ? `${fmtMoney(overdueTotal)} is overdue. ${fmtMoney(outstandingTotal)} remains outstanding in total.`
          : unpaidInvoices.length
            ? `${fmtMoney(outstandingTotal)} remains outstanding${nextDue ? ` · next due ${fmtDate(nextDue.due_at)}` : ""}.`
            : "All issued invoices are paid.",
      button: "Open Finance",
      page: "costs",
      icon: CircleDollarSign,
      tone: overdueInvoices.length ? "has-attention" : unpaidInvoices.length ? "is-progress" : "is-clear",
    },
    {
      id: "readiness",
      title: "Tournament readiness",
      value: onboarding.loading ? "—" : `${readyCount}/${readinessRows.length}`,
      status: onboarding.loading ? "Loading" : readinessRows.length > 0 && readyCount === readinessRows.length ? "All teams ready" : "Preparation in progress",
      detail: onboarding.loading
        ? "Checking each team's onboarding stages."
        : readinessRows.length
          ? `${readyCount} of ${readinessRows.length} teams are tournament-ready. Final preparation is due 1 April 2027.`
          : "No team onboarding records are available.",
      button: "Review team readiness",
      page: "operations",
      icon: Shield,
      tone: readyCount < readinessRows.length ? "is-progress" : "is-clear",
    },
  ] as const;
  const summary = [
    ["Teams in portal", stats.loading ? "—" : stats.data?.teams ?? teams.data.length],
    ["Total rooms", stats.loading ? "—" : stats.data?.rooms ?? "—"],
    ["Matches in tournament", stats.loading ? "—" : stats.data?.matches ?? "—"],
  ];
  return (
    <div className="admin-dashboard">
      <section className="panel dashboard-next-actions">
        <div className="panelhead">
          <div>
            <h3>Next actions</h3>
            <small>Start with approvals, payment follow-up and team readiness.</small>
          </div>
        </div>
        <div className="dashboard-action-grid">
          {actionItems.map((item) => {
            const Icon = item.icon;
            return (
              <article
                className={`dashboard-action-card ${item.tone}`}
                key={item.id}
              >
                <span className="dashboard-action-icon"><Icon aria-hidden="true" /></span>
                <div className="dashboard-action-content">
                  <span className="dashboard-action-status">{item.status}</span>
                  <h4>{item.title}</h4>
                  <p>{item.detail}</p>
                </div>
                <div className="dashboard-action-controls">
                  <strong>{item.value}</strong>
                  <button className="btn secondary" type="button" onClick={() => onNavigate(item.page)}>
                    {item.button}
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      </section>
      <section className="panel dashboard-snapshot">
        <div className="panelhead">
          <div>
            <h3>Tournament snapshot</h3>
            <small>Match control and the day timeline are in Operations.</small>
          </div>
        </div>
        <div className="dashboard-snapshot-grid">
          {summary.map(([label, value]) => (
            <article key={label}>
              <small>{label}</small>
              <strong>{value}</strong>
            </article>
          ))}
        </div>
      </section>
    </div>
  );
}

function OperationsHub({
  refresh,
  onOpenGameControl,
}: {
  refresh: number;
  onOpenGameControl: () => void;
}) {
  const matches = useData("/matches", refresh, true),
    teams = useData("/teams", refresh),
    finance = useData<Row>("/finance", refresh),
    onboarding = useData<Row[]>("/team-onboardings", refresh),
    audit = useData("/audit", refresh),
    checks = useData<HealthCheck>("/tournament-checks", refresh),
    [focusMode, setFocusMode] = useState(false),
    live = matches.data.find((m: Row) => m.status === "live"),
    scheduled = [...matches.data]
      .filter((m: Row) => m.status !== "finished")
      .sort(sortMatches),
    invoiceRows = getInvoiceBalances(finance.data as Row),
    outstandingInvoices = invoiceRows.filter((invoice: Row) => invoice.remaining > 0.009),
    overdueInvoices = outstandingInvoices.filter(isInvoiceOverdue),
    teamChecks = (onboarding.data || []).map((status: Row) => ({
      team: status.team,
      status,
      ready: Boolean(status.stages?.find((stage: Row) => stage.key === "ready")?.done),
    })),
    alerts = [
      ...(checks.data?.issues || []),
      ...teams.data
        .filter((team: Row) => team.review_status === "awaiting_admin")
        .map((team: Row) => `${team.name}: registration review awaiting approval`),
      ...teamChecks
        .filter((item: Row) => item.status.current === "Final preparation" && !item.ready)
        .map((item: Row) => `${item.team.name}: final preparation due 1 April 2027`),
      ...matches.data
        .filter((match: Row) => match.status !== "finished" && (match.referee_ids || []).length !== 2)
        .map((match: Row) => `${match.start_time || "TBD"}: match needs two referees`),
      ...overdueInvoices
        .map((invoice: Row) => `${invoice.team_name || "Team"}: invoice ${invoice.invoice_number || ""} overdue (${fmtMoney(invoice.remaining)})`),
    ],
    due = outstandingInvoices.reduce((sum: number, invoice: Row) => sum + invoice.remaining, 0);
  useEffect(() => {
    try {
      setFocusMode(
        window.localStorage.getItem("pcf-tournament-day-mode") === "1",
      );
    } catch {
      /* local preferences are optional */
    }
  }, []);
  function toggleFocusMode() {
    setFocusMode((value) => {
      const next = !value;
      try {
        window.localStorage.setItem(
          "pcf-tournament-day-mode",
          next ? "1" : "0",
        );
      } catch {
        /* ignore storage failures */
      }
      return next;
    });
  }
  async function downloadBackup() {
    try {
      const backup = await api("/admin/backup"),
        url = URL.createObjectURL(
          new Blob([JSON.stringify(backup, null, 2)], {
            type: "application/json",
          }),
        ),
        link = document.createElement("a");
      link.href = url;
      link.download = `pcf-battle-backup-${new Date().toISOString().slice(0, 10)}.json`;
      link.click();
      URL.revokeObjectURL(url);
      toast.success("Backup downloaded");
    } catch (error: unknown) {
      toast.error(errorMessage(error));
    }
  }
  return (
    <div className={`operations-hub ${focusMode ? "focus-mode" : ""}`}>
      <div className="operations-toolbar">
        <button className="btn" onClick={downloadBackup}>
          <Download /> Download backup
        </button>
        <button
          className="btn primary"
          aria-pressed={focusMode}
          onClick={toggleFocusMode}
        >
          {focusMode ? "Exit tournament-day mode" : "Tournament-day mode"}
        </button>
      </div>
      <div className="operations-summary">
        <article>
          <small>Live now</small>
          <b>
            {live
              ? `${teamName(teams.data, live.home_team_id)} vs ${teamName(teams.data, live.away_team_id)}`
              : "No live match"}
          </b>
        </article>
        <article>
          <small>Open actions</small>
          <b>{alerts.length}</b>
        </article>
        <article>
          <small>Outstanding invoices</small>
          <b>{fmtMoney(due)}</b>
        </article>
        <article>
          <small>Tournament-ready teams</small>
          <b>
            {onboarding.loading ? "—" : `${teamChecks.filter((item: Row) => item.ready).length}/${teamChecks.length}`}
          </b>
        </article>
      </div>
      <section
        className={`panel operations-control ${live ? "has-live-match" : "no-live-match"}`}
      >
        <div className="panelhead">
          <div>
            <h3>Tournament-day match control</h3>
            <small>Control the active match from one focused workspace</small>
          </div>
          {checks.data?.issues && (
            <Badge>              {checks.data.ready                ? "Ready"                : `${checks.data.issues.length} checks`}            </Badge>          )}        </div>        {live ? (          <MatchCard            match={live}            teams={teams.data}            editable
            onChanged={matches.load}
          />
        ) : (
          <div className="empty-state">
            <p>Open Game control to start and operate the active match.</p>
            <button className="btn primary" onClick={onOpenGameControl}>
              Open Game control
            </button>
          </div>
        )}
      </section>
      <div className="operations-columns">
        <section className="panel">
          <div className="panelhead">
            <div>
              <h3>Day timeline</h3>
              <small>Upcoming matches ordered by start time</small>
            </div>
          </div>
          <div className="court-timeline">
            {scheduled.map((m: Row) => (
              <article key={m.id} className={m.status === "live" ? "live" : ""}>
                <time>{m.start_time || "TBD"}</time>
                <span>
                  <b>
                    {teamName(teams.data, m.home_team_id)} —{" "}
                    {teamName(teams.data, m.away_team_id)}
                  </b>
                  <small>
                    {m.match_date ? `${fmtDate(m.match_date)} · ` : ""}
                    {m.court} · Group {m.group_id} · {m.status}
                  </small>
                </span>
              </article>
            ))}
            {!scheduled.length && <Empty text="No upcoming matches" />}
          </div>
        </section>
        <section className="panel">
          <div className="panelhead">
            <div>
              <h3>Action centre</h3>
              <small>Items requiring organization attention</small>
            </div>
            <Badge>{alerts.length}</Badge>
          </div>
          <div className="operations-alerts">
            {alerts.slice(0, 12).map((message: string) => (
              <p key={message}>
                <i />
                {message}
              </p>
            ))}
            {!alerts.length && <Empty text="Everything required is complete" />}
          </div>
        </section>
      </div>
      <section className="panel">
        <div className="panelhead">
          <div>
            <h3>Team readiness</h3>
            <small>
              Track each team&apos;s current onboarding stage and tournament-ready status.
            </small>
          </div>
        </div>
        <div className="readiness-grid">
          {teamChecks.length ? teamChecks.map((item: Row) => (
            <article key={item.team.id} className={item.ready ? "team-readiness-ready" : "team-readiness-incomplete"}>
              <TeamMark team={item.team} />
              <span>
                <b>{item.team.name}</b>
                <small>
                  {item.status.review?.members || 0} members · {item.status.review?.issues || 0} setup issues · {item.status.review?.unassigned || 0} without a room · {item.status.review?.needsMissing || 0} with incomplete needs{item.status.review?.emergencyContactMissing ? " · emergency contact missing" : ""}
                </small>
                <em>
                  {item.ready
                    ? "All onboarding steps complete"
                    : `${item.status.current || "In progress"} · ${item.status.action || "Review team progress"}`}
                </em>
              </span>
              <strong>{item.ready ? "Ready" : "In progress"}</strong>
            </article>
          )) : <Empty text={onboarding.loading ? "Loading team readiness" : "No teams to display"} />}
        </div>
      </section>
      <section className="panel">
        <div className="panelhead">
          <div>
            <h3>Recent audit trail</h3>
            <small>Latest changes for recovery and accountability</small>
          </div>
        </div>
        {audit.data.slice(0, 12).map((entry: Row) => (
          <div className="activity" key={entry.id}>
            <i />
            <span>
              {entry.actor_name || "Admin"} {humanizeAuditAction(entry.action)}
              <small>
                {humanizeAuditEntity(entry.entity_type)} · {fmtDate(entry.created_at)}
              </small>
            </span>
          </div>
        ))}
      </section>
    </div>
  );
}

function Tournament({ refresh }: { refresh: number }) {
  const standings = useData("/standings", refresh),
    groups = useData("/groups", refresh),
    brackets = useData("/brackets", refresh),
    matches = useData("/matches", refresh, true),
    [scheduleBusy, setScheduleBusy] = useState(false),
    [scheduleDates, setScheduleDates] = useState<string[]>([]),
    [scheduleDateInput, setScheduleDateInput] = useState(""),
    [gameMinutes, setGameMinutes] = useState("40"),
    [pauseMinutes, setPauseMinutes] = useState("10"),
    [scheduleStart, setScheduleStart] = useState("09:00"),
    [scheduleEnd, setScheduleEnd] = useState("18:00");
  const autoBracketStarted = useRef(false);
  useEffect(() => {
    const groupMatches = matches.data.filter((match: Row) =>
      ["A", "B", "group-A", "group-B"].includes(String(match.group_id)),
    );
    if (
      autoBracketStarted.current ||
      groupMatches.length < 12 ||
      !groupMatches.every(
        (match: Row) => match.status === "finished" && match.confirmed,
      )
    )
      return;
    if (brackets.data[0]?.ready) return;
    autoBracketStarted.current = true;
    api("/knockout/generate", {
      method: "POST",
      body: JSON.stringify({ mode: "groups" }),
    })
      .then(() => brackets.load())
      .catch(() => {
        autoBracketStarted.current = false;
      });
  }, [matches.data, brackets.data]);
  // Match creation, group assignment, scheduling and brackets live in Matches.
  // Keep Tournament focused on public tournament configuration and standings.
  return (
    <Tabs className="tournament-tabs" defaultValue="standings">
      <TabsList>
        <TabsTrigger value="standings">Standings</TabsTrigger>
      </TabsList>
      <TabsContent value="standings">
        <StandingsTable rows={standings.data} />
      </TabsContent>
    </Tabs>
  );
  async function generateSchedule() {
    setScheduleBusy(true);
    try {
      const result = await api("/groups/generate-schedule", {
        method: "POST",
        body: JSON.stringify({
          dates: scheduleDates,
          game_minutes: Number(gameMinutes),
          pause_minutes: Number(pauseMinutes),
          start_time: scheduleStart,
          end_time: scheduleEnd,
        }),
      });
      toast.success(`${result.created || 0} group matches generated`);
    } catch (e: unknown) {
      toast.error(errorMessage(e));
    } finally {
      setScheduleBusy(false);
    }
  }
  async function generate() {
    try {
      await api("/knockout/generate", {
        method: "POST",
        body: JSON.stringify({ mode: "groups" }),
      });
      toast.success("Championship and consolation brackets generated");
      brackets.load();
    } catch (e: unknown) {
      toast.error(errorMessage(e));
    }
  }
  return (
    <Tabs className="tournament-tabs" defaultValue="standings">
      <TabsList>
        <TabsTrigger value="standings">Standings</TabsTrigger>
        <TabsTrigger value="groups">Groups</TabsTrigger>
      </TabsList>
      <TabsContent value="standings">
        <StandingsTable rows={standings.data} />
      </TabsContent>
      <TabsContent value="groups">
        <GroupBuilder refresh={refresh} />
        <section className="panel schedule-generator">
          <div className="panelhead">
            <div>
              <h3>Automatic group schedule</h3>
              <small>
                Creates missing round-robin matches and spaces rounds for team
                rest.
              </small>
            </div>
            <button
              className="btn primary"
              onClick={generateSchedule}
              disabled={scheduleBusy}
            >
              {scheduleBusy ? "Generating…" : "Generate schedule"}
            </button>
          </div>
          <div className="schedule-options">
            <label>
              <span>Dates</span>
              <input
                type="date"
                value={scheduleDateInput}
                onClick={(event) => {
                  event.currentTarget.showPicker?.();
                }}
                onChange={(event) => {
                  const value = event.target.value;
                  setScheduleDateInput(value);
                  if (value && !scheduleDates.includes(value))
                    setScheduleDates((dates) => [...dates, value].sort());
                }}
              />
              <div className="selected-dates">
                {scheduleDates.map((date) => (
                  <button
                    type="button"
                    key={date}
                    onClick={() =>
                      setScheduleDates((dates) =>
                        dates.filter((item) => item !== date),
                      )
                    }
                  >
                    {fmtDate(date)} ×
                  </button>
                ))}
              </div>
              <small>Add each tournament date with the calendar.</small>
            </label>
            <label>
              <span>Game length</span>
              <input
                type="number"
                min="1"
                value={gameMinutes}
                onChange={(event) => setGameMinutes(event.target.value)}
              />
              <small>Minutes per match</small>
            </label>
            <label>
              <span>Pause / break</span>
              <input
                type="number"
                min="0"
                value={pauseMinutes}
                onChange={(event) => setPauseMinutes(event.target.value)}
              />
              <small>Minutes between starts</small>
            </label>
            <label>
              <span>Playing window</span>
              <div className="schedule-time-range">
                <input
                  type="time"
                  value={scheduleStart}
                  onChange={(event) => setScheduleStart(event.target.value)}
                />
                <input
                  type="time"
                  value={scheduleEnd}
                  onChange={(event) => setScheduleEnd(event.target.value)}
                />
              </div>
              <small>Start and end time</small>
            </label>
          </div>
        </section>
        <div className="dashgrid">
          {groups.data.map((g) => (
            <section className="panel" key={g.id}>
              <div className="panelhead">
                <div>
                  <h3>Group {g.name}</h3>
                  <small>
                    {(g.team_ids || []).length} teams · round-robin format
                  </small>
                </div>
              </div>
              {(g.team_ids || []).map((id: string, i: number) => (
                <div className="grouprow" key={id}>
                  <b>{i + 1}</b>
                  <span>{id}</span>
                </div>
              ))}
            </section>
          ))}
        </div>
      </TabsContent>
    </Tabs>
  );
}
function PracticalPhotoSetting({
  tournamentId,
  slot,
  initialImage,
}: {
  tournamentId: string;
  slot: "venue" | "hotel";
  initialImage?: string;
}) {
  const [image, setImage] = useState(initialImage || ""),
    [busy, setBusy] = useState(false);
  useEffect(() => setImage(initialImage || ""), [initialImage, tournamentId]);
  const title = slot === "venue" ? "Venue photo" : "Hotel photo";
  async function upload(event: ChangeEvent<HTMLInputElement>) {
    const selected = event.currentTarget.files?.[0];
    if (!selected) return;
    event.currentTarget.value = "";
    setBusy(true);
    try {
      const file = await prepareUploadFile(selected);
      if (!["image/jpeg", "image/png", "image/webp", "image/gif"].includes(file.type))
        throw new Error("Choose a JPEG, PNG, WebP or GIF image.");
      if (file.size > 4 * 1024 * 1024) throw new Error("Images must be 4 MB or smaller.");
      const form = new FormData();
      form.append("file", file);
      const response = await fetch(`/api/tournaments/${encodeURIComponent(tournamentId)}/practical-images/${slot}`, {
        method: "POST",
        credentials: "same-origin",
        body: form,
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || "Image upload failed");
      setImage(result.image);
      toast.success(`${title} updated`);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    setBusy(true);
    try {
      await api(`/tournaments/${encodeURIComponent(tournamentId)}/practical-images/${slot}`, { method: "DELETE" });
      setImage("");
      toast.success(`${title} removed`);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="practical-photo-setting portal-field wide">
      <span>{title}</span>
      <div className="practical-photo-setting-preview">
        {image ? <img src={image} alt={`Current ${slot} photo`} /> : <div><Hotel aria-hidden="true" /><span>No photo uploaded</span></div>}
      </div>
      <div className="practical-photo-setting-actions">
        <label className="btn small">
          {busy ? "Working…" : image ? "Replace photo" : "Upload photo"}
          <input type="file" accept="image/jpeg,image/png,image/webp,image/gif" onChange={upload} disabled={busy} />
        </label>
        {image && <button className="btn danger small" type="button" onClick={remove} disabled={busy}>Remove photo</button>}
        <small>Use a clear landscape image. JPEG, PNG, WebP or GIF; maximum 4 MB.</small>
      </div>
    </div>
  );
}

function TournamentManager({ refresh }: { refresh: number }) {
  const tournaments = useData("/tournaments", refresh),
    checks = useData<HealthCheck>("/tournament-checks", refresh),
    active = tournaments.data.find((t: Row) => t.active) || tournaments.data[0],
    [busy, setBusy] = useState(false),
    [creatingEdition, setCreatingEdition] = useState(false);
  async function activateEdition(id: string) {
    try {
      await api(`/tournaments/${id}/activate`, { method: "POST" });
      toast.success("Public tournament edition changed");
      tournaments.load();
    } catch (error: unknown) {
      toast.error(errorMessage(error));
    }
  }
  async function deleteEdition(id: string, password?: string) {
    try {
      await api(`/tournaments/${id}`, {
        method: "DELETE",
        body: JSON.stringify({ password }),
      });
      toast.success("Tournament edition deleted");
      tournaments.load();
    } catch (error: unknown) {
      toast.error(errorMessage(error));
      throw error;
    }
  }
  async function createEdition(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body = Object.fromEntries(new FormData(event.currentTarget));
    try {
      const created = await api("/tournaments", {
        method: "POST",
        body: JSON.stringify({
          ...body,
          active: 0,
          registration_mode: 1,
          registration_enabled: 0,
        }),
      });
      await api(`/tournaments/${created.id}/activate`, { method: "POST" });
      toast.success("New tournament edition created");
      setCreatingEdition(false);
      tournaments.load();
    } catch (error: unknown) {
      toast.error(errorMessage(error));
    }
  }
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!active) return;
    setBusy(true);
    const body: any = Object.fromEntries(new FormData(e.currentTarget));
    body.active = 1;
    for (const key of [
      "registration_mode",
      "registration_enabled",
      "live_enabled",
      "show_tournament",
      "show_referees",
      "emergency_enabled",
      "show_livestream",
      "show_about",
      "show_teams",
      "show_matches",
      "show_brackets",
      "show_statistics",
      "show_gallery",
    ])
      body[key] = Number(body[key]);
    try {
      await api(`/tournaments/${active.id}`, {
        method: "PUT",
        body: JSON.stringify(body),
      });
      toast.success("Tournament website details updated");
      tournaments.load();
    } catch (err: unknown) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <section className="panel edition-manager">
        <div className="panelhead">
          <div>
            <h3>Tournament editions</h3>
            <small>Select the public edition or prepare a new one</small>
          </div>
          <button
            className="btn primary"
            onClick={() => setCreatingEdition(true)}
          >
            <Plus /> New edition
          </button>
        </div>
        <div className="edition-list" role="list">
          {tournaments.data.map((edition: Row) => (
            <div
              key={edition.id}
              className={`edition-row${edition.active ? " active" : ""}`}
              role="listitem"
            >
              <div className="edition-row-copy">
                <b>{String(edition.name).replace(/^PCH\b/i, "PCF")}</b>
                <small>
                  {edition.start_date || "Dates not set"} ·{" "}
                  {edition.city || "Location not set"}
                </small>
              </div>
              {edition.active ? (
                <Badge>Public</Badge>
              ) : (
                <div className="row-actions">
                  <button
                    type="button"
                    className="edition-row-action"
                    onClick={() => activateEdition(edition.id)}
                  >
                    Make public
                  </button>
                  <Confirm
                    title="Delete tournament edition?"
                    text={`This permanently deletes ${edition.name}'s matches, schedule, groups and registrations. Admin accounts are preserved.`}
                    passwordInput
                    confirmLabel="Delete edition"
                    onConfirm={(password) => deleteEdition(edition.id, password)}
                  >
                    <button type="button" className="danger-link">
                      Delete
                    </button>
                  </Confirm>
                </div>
              )}
            </div>
          ))}
        </div>
      </section>
      <section className="panel">
        <div className="panelhead">
          <div>
            <h3>Tournament Health Check</h3>
            <small>Resolve these checks before publishing the schedule.</small>
          </div>
          <Badge>
            {checks.data?.ready
              ? "Ready to publish"
              : `${(checks.data?.issues || []).length} issues`}
          </Badge>
        </div>
        {checks.loading ? (
          <p className="muted">Checking tournament data…</p>
        ) : checks.error ? (
          <div className="inline-error">
            <span>{checks.error}</span>
            <button className="btn" onClick={() => checks.load()}>
              Retry
            </button>
          </div>
        ) : checks.data?.ready ? (
          <p className="success-text">
            ✓ Teams, schedule, conflicts, bracket and assignments passed.
          </p>
        ) : (
          <ul className="health-check-list">
            {(checks.data?.issues || ["No active tournament edition"]).map(
              (issue: string) => (
                <li key={issue}>⚠ {issue}</li>
              ),
            )}
          </ul>
        )}
      </section>
      <section className="panel">
        <div className="panelhead">
          <div>
            <h3>Tournament website</h3>
            <small>
              Control public visibility, visitor information and the tournament
              assistant
            </small>
          </div>
        </div>
        {active ? (
          <>
            <SetupReadiness tournament={active} />
            <form className="portal-form tournament-details" onSubmit={save}>
              <h3 className="form-section-title first">Edition details</h3>
              <Field
                label="Tournament name"
                name="name"
                defaultValue={active.name}
                required
              />
              <Field
                label="Start date"
                name="start_date"
                type="date"
                defaultValue={active.start_date}
                required
              />
              <Field
                label="End date"
                name="end_date"
                type="date"
                defaultValue={active.end_date}
                required
              />
              <Field
                label="City"
                name="city"
                defaultValue={active.city}
                required
              />
              <Field
                label="Country"
                name="country"
                defaultValue={active.country}
                required
              />
              <h3 className="form-section-title">Publication mode</h3>
              <Field
                label="Website mode"
                name="registration_mode"
                children={
                  <select
                    name="registration_mode"
                    defaultValue={active.registration_mode || 0}
                  >
                    <option value="0">Tournament published</option>
                    <option value="1">Registration phase</option>
                  </select>
                }
              />
              <Field
                label="Registrations"
                name="registration_enabled"
                children={
                  <select
                    name="registration_enabled"
                    defaultValue={active.registration_enabled ?? 1}
                  >
                    <option value="1">Open</option>
                    <option value="0">Closed</option>
                  </select>
                }
              />
              <Field
                label="Registration message"
                name="public_message"
                defaultValue={
                  active.public_message ||
                  "Team registration is currently open. Tournament details will be published soon."
                }
              />
              <h3 className="form-section-title">
                Homepage and public sections
              </h3>
              {[
                ["live_enabled", "Live functionality"],
                ["show_tournament", "Tournament page"],
                ["show_referees", "Tournament referees"],
                ["emergency_enabled", "Emergency banner"],
                ["show_about", "Practical information"],
                ["show_teams", "Participating teams"],
                ["show_matches", "Matches and schedule"],
                ["show_brackets", "Brackets"],
                ["show_statistics", "Statistics"],
                ["show_gallery", "Media"],
                ["show_livestream", "Livestream"],
              ].map(([name, label]) => (
                <VisibilityField
                  key={`${active.id}-${name}`}
                  label={label}
                  name={name}
                  defaultValue={active[name] ?? 1}
                />
              ))}
              <Field
                label="Emergency message"
                name="emergency_message"
                defaultValue={active.emergency_message || ""}
                placeholder="Important tournament update for visitors"
              />
              <label className="portal-field wide">
                <span>Google Drive Media URL</span>
                <input
                  name="gallery_url"
                  type="url"
                  defaultValue={active.gallery_url || ""}
                  placeholder="https://drive.google.com/drive/folders/…"
                />
                <small>
                  Paste the deployed Google Apps Script URL for a native photo
                  media gallery, or a publicly shared Google Drive folder link.
                  Turn on the Media switch above to show it in the public menu.
                </small>
              </label>
              <Field
                label="YouTube livestream URL"
                name="livestream_url"
                type="url"
                defaultValue={active.livestream_url || ""}
                placeholder="https://www.youtube.com/watch?v=…"
              />
              <h3 className="form-section-title">Practical page</h3>
              <Field
                label="Opening hours / daily schedule"
                name="opening_hours"
                defaultValue={active.opening_hours}
              />
              <h4 className="form-section-title">Venue details</h4>
              <PracticalPhotoSetting tournamentId={active.id} slot="venue" initialImage={active.venue_image} />
              <Field
                label="Venue name"
                name="venue_name"
                defaultValue={active.venue_name}
              />
              <Field
                label="Venue address"
                name="venue_address"
                defaultValue={active.venue_address}
              />
              <label className="portal-field wide">
                <span>Venue parking information</span>
                <textarea name="parking_info" rows={3} defaultValue={active.parking_info || ""} placeholder="Parking locations, cost, hours and bus drop-off details" />
              </label>
              <label className="portal-field wide">
                <span>Venue accessibility information</span>
                <textarea name="accessibility_info" rows={3} defaultValue={active.accessibility_info || ""} placeholder="Step-free entrance, accessible toilets, seating and charging information" />
              </label>
              <h4 className="form-section-title">Hotel details</h4>
              <PracticalPhotoSetting tournamentId={active.id} slot="hotel" initialImage={active.hotel_image} />
              <Field
                label="Hotel name"
                name="hotel_name"
                defaultValue={active.hotel_name}
              />
              <Field
                label="Hotel address"
                name="hotel_address"
                defaultValue={active.hotel_address}
              />
              <Field
                label="Check-in time"
                name="hotel_checkin"
                defaultValue={active.hotel_checkin}
                placeholder="For example, 15:00"
              />
              <Field
                label="Check-out time"
                name="hotel_checkout"
                defaultValue={active.hotel_checkout}
                placeholder="For example, 12:00"
              />
              <label className="portal-field wide">
                <span>Hotel accessibility information</span>
                <textarea name="hotel_accessibility_info" rows={3} defaultValue={active.hotel_accessibility_info || ""} placeholder="Accessible rooms, step-free routes, bathrooms and assistance arrangements" />
              </label>
              <label className="portal-field wide">
                <span>Other hotel information</span>
                <textarea name="hotel_info" rows={3} defaultValue={active.hotel_info || ""} placeholder="Included stay, breakfast, transport or team-specific information" />
              </label>
              <h3 className="form-section-title">
                Participation and accommodation pricing
              </h3>
              <Field
                label="Base tournament price per person"
                name="fixed_tournament_costs"
                type="number"
                defaultValue={active.fixed_tournament_costs || 0}
              />
              <Field
                label="Single room supplement per person"
                name="single_room_supplement"
                type="number"
                defaultValue={active.single_room_supplement || 0}
              />
              <p className="form-help wide">
                All rooms use the same central price. The total is calculated
                as: number of delegation members × base price, plus the
                supplement when a room has only one assigned person.
              </p>
              {[
                ["catering_info", "Catering information"],
                ["format_rules", "Tournament format and match rules"],
                ["pcf_battle_info", "What is Powerchair Floorball Battle?"],
                ["award_info", "Award ceremony information"],
                ["visitor_info", "Other visitor and delegation information"],
              ].map(([name, label]) => (
                <label className="portal-field wide" key={name}>
                  <span>{label}</span>
                  <textarea
                    name={name}
                    rows={4}
                    defaultValue={active[name] || ""}
                  />
                </label>
              ))}
              <h3 className="form-section-title">AI Knowledge</h3>
              <AiKnowledgeEditor key={active.id} initialValue={active.chatbot_knowledge || ""} />
              <div className="form-actions">
                <button className="btn primary" disabled={busy}>
                  {busy ? "Saving…" : "Save website settings"}
                </button>
              </div>
            </form>
          </>
        ) : (
          <Empty text="No active tournament" />
        )}
      </section>
      <Modal
        title="Create tournament edition"
        open={creatingEdition}
        onOpenChange={setCreatingEdition}
      >
        <form className="portal-form" onSubmit={createEdition}>
          <Field
            label="Edition name"
            name="name"
            placeholder="PCF Battle 2028"
            required
          />
          <Field label="Start date" name="start_date" type="date" required />
          <Field label="End date" name="end_date" type="date" required />
          <Field label="City" name="city" required />
          <Field label="Country" name="country" required />
          <FormButtons
            busy={false}
            onCancel={() => setCreatingEdition(false)}
          />
        </form>
      </Modal>
    </>
  );
}
function SetupReadiness({ tournament }: { tournament: Row }) {
  const checks = [
      ["Dates", tournament.start_date && tournament.end_date],
      ["Location", tournament.city && tournament.country],
      ["Venue", tournament.venue_name && tournament.venue_address],
      ["Hotel", tournament.hotel_name && tournament.hotel_address],
      [
        "Practical information",
        tournament.opening_hours && tournament.catering_info,
      ],
    ] as [string, any][],
    complete = checks.filter(([, value]) => value).length,
    percent = Math.round((complete / checks.length) * 100);
  return (
    <aside className="setup-readiness" aria-label="Website setup progress">
      <div>
        <b>Website readiness</b>
        <strong>{percent}%</strong>
      </div>
      <span>
        <i style={{ width: `${percent}%` }} />
      </span>
      {complete < checks.length && (
        <small>
          Still missing:{" "}
          {checks
            .filter(([, value]) => !value)
            .map(([label]) => label)
            .join(", ")}
        </small>
      )}
    </aside>
  );
}
function PreRegistrations({ refresh }: { refresh: number }) {
  const rows = useData("/preregistrations", refresh);
  const [busy, setBusy] = useState<string | null>(null);
  const [decisions, setDecisions] = useState<Record<string, "selected" | "rejected">>({});
  async function sendConfirmation(row: Row, forceResend = false) {
    setBusy(row.id);
    try {
      await api(`/preregistrations/${row.id}/confirmation`, {
        method: "POST",
        ...(forceResend ? { body: JSON.stringify({ force: true }) } : {}),
      });
      toast.success(forceResend
        ? "Confirmation resend accepted by the email provider for " + row.club_name
        : "Confirmation accepted by the email provider for " + row.club_name);
      rows.load();
    } catch (error: unknown) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(null);
    }
  }
  async function selectTeam(row: Row) {
    if (row.selection_email_sent_at) return;
    setBusy(row.id);
    try {
      const result = await api(`/preregistrations/${row.id}/select`, {
        method: "POST",
      });
      toast.success(
        result.emailSent
          ? `Selection confirmation and portal code sent to ${row.club_name}`
          : "Selection recorded",
      );
      setDecisions((current) => ({ ...current, [row.id]: "selected" }));
      rows.load();
    } catch (error: unknown) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(null);
    }
  }
  async function notifyNotSelected(row: Row) {
    setBusy(row.id);
    try {
      const result = await api(`/preregistrations/${row.id}/waiting-list`, {
        method: "POST",
      });
      toast.success(
        result.emailSent
          ? `Non-selection email sent to ${row.club_name}`
          : "Email recorded",
      );
      setDecisions((current) => ({ ...current, [row.id]: "rejected" }));
      rows.load();
    } catch (error: unknown) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(null);
    }
  }
  return (
    <section className="panel teams-registrations-panel">
      <div className="panelhead">
        <div>
          <h3>Registered teams</h3>
          <small>
            {rows.data.length} teams currently on the registration list
          </small>
        </div>
      </div>
      {rows.data.length ? (
        <div className="portal-table">
          {rows.data.map((r: Row) => {
            const decision = decisions[r.id] || (r.selected || r.selection_email_sent_at ? "selected" : r.waiting_list ? "rejected" : "");
            return (
            <div
              className={`registration-card-v2${decision === "selected" ? " selection-approved" : decision === "rejected" ? " selection-rejected" : ""}`}
              key={r.id}
            >
              <TeamMark team={r} />
              <span>
                <b>{r.club_name}</b>
                <small>
                  {r.email} · Registered {fmtDate(r.created_at)}
                </small>
              </span>
                <div className="registration-statuses">
                {r.registration_confirmation_sent_at ? (
                  <>
                    <span className="status-chip">Provider accepted</span>
                    <Confirm
                      title="Resend confirmation email"
                      text={`Resend the registration confirmation to ${r.email}?`}
                      onConfirm={() => sendConfirmation(r, true)}
                    >
                      <button className="status-chip" type="button" disabled={busy === r.id}>
                        {busy === r.id ? "Sending confirmation…" : "Resend confirmation"}
                      </button>
                    </Confirm>
                  </>
                ) : (
                  <button className="status-chip" type="button" disabled={busy === r.id} onClick={() => sendConfirmation(r)}>
                    {busy === r.id ? "Sending confirmation…" : "Send confirmation"}
                  </button>
                )}
                <span className="status-chip">
                  {r.selection_email_sent_at
                    ? "Selection sent"
                    : "Selection pending"}
                </span>
                <span className="status-chip">
                  {r.portal_invitation_sent_at
                    ? "Portal code sent"
                    : "Portal code pending"}
                </span>
              </div>
              <div className="registration-actions">
              {r.selection_email_sent_at ? (
                <button
                  className="btn primary small registration-action registration-choice-action"
                  disabled
                >
                  Selected
                </button>
              ) : (
                <>
                  <Confirm
                    title="Confirm team selection"
                    text={`Select ${r.club_name} for PCF BATTLE? The confirmation email will include the portal code and tournament information.`}
                    confirmLabel="Confirm"
                    onConfirm={() => selectTeam(r)}
                  >
                    <button
                      className="btn primary small registration-action registration-choice-action"
                      disabled={busy === r.id}
                    >
                      {busy === r.id ? "Sending…" : "Select"}
                    </button>
                  </Confirm>
                  <Confirm
                    title="Tell team they were not selected"
                    text={`Send ${r.club_name} an email explaining that they were not selected and offering the waiting list?`}
                    onConfirm={() => notifyNotSelected(r)}
                  >
                    {r.waiting_list ? (
                      <button className="btn small registration-action" disabled>
                        Waiting-list email sent
                      </button>
                    ) : (
                      <button
                        className="btn small registration-action registration-choice-action"
                        disabled={busy === r.id}
                      >
                        {busy === r.id
                          ? "Sending…"
                          : "Waiting list"}
                      </button>
                    )}
                  </Confirm>
                </>
              )}
              <Confirm
                title="Delete registration"
                text={`Delete the registration from ${r.club_name}? This will not delete an existing team.`}
                onConfirm={async () => {
                  try {
                    await api(`/preregistrations/${r.id}`, {
                      method: "DELETE",
                    });
                    toast.success("Registration deleted");
                    rows.load();
                  } catch (error: unknown) {
                    toast.error(errorMessage(error));
                  }
                }}
              >
                <button className="icon-danger registration-delete" type="button" aria-label={`Delete ${r.club_name}`} title="Delete registration">
                  <Trash2 aria-hidden="true" />
                </button>
              </Confirm>
              </div>
            </div>
            );
          })}
        </div>
      ) : (
        <Empty text="No pre-registrations yet" />
      )}
    </section>
  );
}

function SelectedRegistrations({ refresh }: { refresh: number }) {
  const rows = useData("/preregistrations", refresh),
    selected = rows.data.filter(
      (r: Row) => r.selected || r.selection_email_sent_at,
    ),
    [busy, setBusy] = useState<string | null>(null);
  async function invite(row: Row) {
    setBusy(row.id);
    try {
      await api(`/preregistrations/${row.id}/invite`, { method: "POST" });
      toast.success(`Portal code sent to ${row.club_name}`);
      rows.load();
    } catch (error: unknown) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(null);
    }
  }
  return (
    <section className="panel teams-selected-panel">
      <div className="panelhead">
        <div>
          <h3>Selected teams</h3>
          <small>{selected.length} teams selected for participation</small>
        </div>
        <span className="muted">New selection confirmations include the portal code</span>
      </div>
      {selected.length ? (
        <div className="portal-table">
          {selected.map((r: Row) => (
            <div className="portal-row registration-row selection-approved" key={r.id}>
              <TeamMark team={r} />
              <span>
                <b>{r.club_name}</b>
                <small>{r.email}</small>
              </span>
              <div className="registration-statuses">
                <span className="status-chip">Selected</span>
                <span className="status-chip">
                  {r.portal_invitation_sent_at
                    ? "Portal code sent"
                    : "Portal code pending"}
                </span>
              </div>
              {r.portal_invitation_sent_at ? (
                <span className="invite-complete">Portal code sent</span>
              ) : (
                <button
                  className="btn primary small"
                  disabled={busy === r.id}
                  onClick={() => invite(r)}
                >
                  {busy === r.id ? "Sending…" : "Send missing portal code"}
                </button>
              )}
            </div>
          ))}
        </div>
      ) : (
        <Empty text="No selected teams yet" />
      )}
    </section>
  );
}
function MatchesAdmin({ refresh }: { refresh: number }) {
  const [view, setView] = useState<
    "schedule" | "bracket" | "groups" | "standings"
  >("schedule");
  return (
    <>
      <div className="match-workspace-tabs">
        <button
          className={view === "schedule" ? "active" : ""}
          onClick={() => setView("schedule")}
        >
          Schedule
        </button>
        <button
          className={view === "bracket" ? "active" : ""}
          onClick={() => setView("bracket")}
        >
          Bracket Builder
        </button>
        <button
          className={view === "groups" ? "active" : ""}
          onClick={() => setView("groups")}
        >
          Groups
        </button>
        <button
          className={view === "standings" ? "active" : ""}
          onClick={() => setView("standings")}
        >
          Standings
        </button>
      </div>
      {view === "schedule" ? (
        <ScheduleWorkspace refresh={refresh} />
      ) : view === "bracket" ? (
        <BracketBuilder refresh={refresh} />
      ) : view === "groups" ? (
        <GroupBuilder refresh={refresh} />
      ) : (
        <StandingsAdmin refresh={refresh} />
      )}
    </>
  );
}
function StandingsAdmin({ refresh }: { refresh: number }) {
  const standings = useData("/standings", refresh);
  return (
    <section className="panel">
      <div className="panelhead">
        <div>
          <h3>Standings</h3>
          <small>Calculated from confirmed match results</small>
        </div>
      </div>
      <StandingsTable rows={standings.data} />
    </section>
  );
}

function BracketView({
  data,
  bracketId,
  matches = [],
}: {
  data: any;
  bracketId?: string;
  matches?: Row[];
}) {
  const intermediate = data.consolation || [],
    semifinals = data.championship || [],
    finals = data.finals?.length
      ? data.finals
      : [
          {
            key: "KO:7th",
            title: "7th / 8th place final",
            a: "Loser 5A",
            b: "Loser 5B",
          },
          {
            key: "KO:5th",
            title: "5th / 6th place final",
            a: "Winner 5A",
            b: "Winner 5B",
          },
          {
            key: "KO:3rd",
            title: "3rd / 4th place final",
            a: "Loser SF1",
            b: "Loser SF2",
          },
          {
            key: "KO:final",
            title: "Grand final · 1st / 2nd place",
            a: "Winner SF1",
            b: "Winner SF2",
          },
        ];
  // Breaks are managed exclusively by Matches → Schedule. Keeping a second
  // bracket-local break list caused refreshes to restore stale positions.
  const breaks: any[] = [];
  const setBreaks = (_value: unknown) => {};
  const games = [
    {
      time: "09:00",
      game: intermediate[0],
      label: "Intermediate Round",
      tone: "intermediate",
    },
    {
      time: "10:00",
      game: intermediate[1],
      label: "Intermediate Round",
      tone: "intermediate",
    },
    { time: "11:00", game: semifinals[0], label: "Semifinal", tone: "semi" },
    { time: "12:00", game: semifinals[1], label: "Semifinal", tone: "semi" },
    {
      time: "13:00",
      game: finals.find((g: any) => g.key === "KO:7th"),
      label: "7th & 8th place",
      tone: "place",
    },
    {
      time: "14:00",
      game: finals.find((g: any) => g.key === "KO:5th"),
      label: "5th & 6th place",
      tone: "place",
    },
    {
      time: "15:00",
      game: finals.find((g: any) => g.key === "KO:3rd"),
      label: "3rd & 4th place",
      tone: "place",
    },
    {
      time: "16:30",
      game: finals.find((g: any) => g.key === "KO:final"),
      label: "1st & 2nd place",
      tone: "final",
    },
  ];
  const [order, setOrder] = useState([
    ...games.map((g) => g.game?.key || `slot-${g.time}`),
    ...breaks.map((b) => b.id),
  ]);
  const [dragged, setDragged] = useState<string | null>(null);
  const orderedItems = order
    .map(
      (key) =>
        games.find((g) => (g.game?.key || `slot-${g.time}`) === key) ||
        breaks.find((b) => b.id === key),
    )
    .filter(Boolean) as any[];
  async function move(key: string) {
    const from = order.indexOf(dragged || ""),
      to = order.indexOf(key);
    if (from < 0 || to < 0 || from === to) return;
    const next = [...order],
      [item] = next.splice(from, 1);
    next.splice(to, 0, item);
    setOrder(next);
    setDragged(null);
    try {
      const slots = [
        "09:00",
        "10:00",
        "11:00",
        "12:00",
        "13:00",
        "14:00",
        "15:00",
        "16:30",
      ];
      await Promise.all(
        next.map((gameKey, index) => {
          const match = matches.find((m) => m.group_id === gameKey);
          return match
            ? api(`/matches/${match.id}`, {
                method: "PUT",
                body: JSON.stringify({ start_time: slots[index] }),
              })
            : Promise.resolve();
        }),
      );
      toast.success("Bracket order saved");
    } catch (error: unknown) {
      toast.error(errorMessage(error));
    }
  }
  async function saveBreaks(_next: unknown[]) {
    /* breaks belong to the unified schedule */
  }
  return (
    <div className="visual-brackets admin-bracket-timeline">
      <div className={`bracket-readiness ${data.ready ? "ready" : "waiting"}`}>
        <b>
          {data.ready
            ? "Final group positions assigned"
            : "Waiting for confirmed group results"}
        </b>
        <span>{data.message}</span>
      </div>
      <section className="admin-bracket-list">
        <div className="bracket-board-help">
          Drag knockout matches in Matches → Schedule. Times shown here come
          from the saved match schedule.
        </div>
        {orderedItems.map((item: any, i: number) => {
          const key = item.game?.key || item.id;
          const savedMatch = item.game
            ? matches.find((m) => m.group_id === item.game.key)
            : null;
          const time = savedMatch?.start_time || item.time || "TBD";
          return item.game ? (
            <article key={key}>
              <time>{time}</time>
              <div>
                <strong>
                  {item.game.a || "Empty spot 1"} <i>–</i>{" "}
                  {item.game.b || "Empty spot 2"}
                </strong>
                <small className={item.tone}>{item.label}</small>
              </div>
            </article>
          ) : null;
        })}
      </section>
    </div>
  );
}
function StandingsTable({ rows }: { rows: Row[] }) {
  const groups = ["A", "B"];
  const Table = ({ group }: { group: string }) => (
    <div className="table standings-group-table">
      <h4>Group {group}</h4>
      <table className="standings-table">
        <colgroup>
          <col className="standings-col-rank" />
          <col className="standings-col-team" />
          <col className="standings-col-stat" />
          <col className="standings-col-stat" />
          <col className="standings-col-stat" />
        </colgroup>
        <thead>
          <tr>
            <th>#</th>
            <th>Team</th>
            <th>PLD</th>
            <th>PTS</th>
            <th>+/-</th>
          </tr>
        </thead>
        <tbody>
          {rows
            .filter(
              (t) =>
                String(t.group_id)
                  .replace(/^group-/, "")
                  .toUpperCase() === group,
            )
            .map((t, i) => (
              <tr key={t.id}>
                <td>
                  <b>{i + 1}</b>
                </td>
                <td>
                  <span className="teamcell">
                    <TeamMark team={t} />
                    <b>{t.name}</b>
                  </span>
                </td>
                <td>{t.played}</td>
                <td>
                  <b className="points">{t.points}</b>
                </td>
                <td>
                  {t.goalDifference > 0 ? "+" : ""}
                  {t.goalDifference}
                </td>
              </tr>
            ))}
        </tbody>
      </table>
    </div>
  );
  return (
    <div className="standings-columns">
      {groups.map((group) => (
        <Table key={group} group={group} />
      ))}
    </div>
  );
}

function LegacyMatchesAdmin({
  refresh,
  showWorkspace = true,
}: {
  refresh: number;
  showWorkspace?: boolean;
}) {
  const matches = useData("/matches", refresh, true),
    teams = useData("/teams", refresh),
    refs = useData("/referees", refresh),
    [editing, setEditing] = useState<Row | null | undefined>(undefined),
    [q, setQ] = useState(""),
    [status, setStatus] = useState("all");
  const filtered = matches.data
    .filter(
      (m) =>
        (status === "all" || m.status === status) &&
        `${teamName(teams.data, m.home_team_id)} ${teamName(teams.data, m.away_team_id)} ${m.court}`
          .toLowerCase()
          .includes(q.toLowerCase()),
    )
    .sort((a, b) =>
      a.status === "live" ? -1 : b.status === "live" ? 1 : sortMatches(a, b),
    );
  const scheduleWarnings = useMemo(() => {
    const warnings: string[] = [];
    matches.data.forEach((match: Row, index: number) => {
      matches.data.slice(index + 1).forEach((other: Row) => {
        if (
          !match.start_time ||
          match.start_time !== other.start_time ||
          (match.match_date || "") !== (other.match_date || "")
        )
          return;
        if (match.court && match.court === other.court)
          warnings.push(`${match.start_time}: ${match.court} is double-booked`);
        const teamsA = [match.home_team_id, match.away_team_id];
        if (
          teamsA.some((id) =>
            [other.home_team_id, other.away_team_id].includes(id),
          )
        )
          warnings.push(`${match.start_time}: a team is scheduled twice`);
        if (
          (match.referee_ids || []).some((id: string) =>
            (other.referee_ids || []).includes(id),
          )
        )
          warnings.push(`${match.start_time}: a referee is scheduled twice`);
      });
    });
    return [...new Set(warnings)];
  }, [matches.data]);
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const b: any = Object.fromEntries(new FormData(e.currentTarget));
    b.referee_ids = [b.referee_1, b.referee_2].filter(Boolean);
    delete b.referee_1;
    delete b.referee_2;
    if (!editing?.id) {
      b.home_score = 0;
      b.away_score = 0;
    }
    if (b.referee_ids.length !== 2 || new Set(b.referee_ids).size !== 2)
      return toast.error("Choose two different referees");
    try {
      editing?.id
        ? await api(`/matches/${editing.id}`, {
            method: "PUT",
            body: JSON.stringify({ ...b, version: editing.version }),
          })
        : await api("/matches", {
            method: "POST",
            body: JSON.stringify(b),
          });
      toast.success("Match saved");
      setEditing(undefined);
      await matches.load();
    } catch (e: unknown) {
      toast.error(errorMessage(e));
    }
  }
  const [view, setView] = useState<"schedule" | "bracket">("schedule");
  return (
    <>
      {showWorkspace && (
        <>
          <div className="match-workspace-tabs">
            <button
              className={view === "schedule" ? "active" : ""}
              onClick={() => setView("schedule")}
            >
              Schedule
            </button>
            <button
              className={view === "bracket" ? "active" : ""}
              onClick={() => setView("bracket")}
            >
              Bracket Builder
            </button>
          </div>
          {view === "schedule" ? (
            <ScheduleWorkspace refresh={refresh} onMatchesChanged={matches.load} />
          ) : (
            <BracketBuilder refresh={refresh} />
          )}
        </>
      )}
      <section className="panel">
        <div className="panelhead">
          <h3>All matches</h3>
          <button className="btn primary" onClick={() => setEditing(null)}>
            <Plus /> Add match
          </button>
        </div>
        <div className="filters">
          <Search />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search team or court"
          />
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="all">All statuses</option>
            <option value="scheduled">Scheduled</option>
            <option value="live">Live</option>
            <option value="finished">Finished</option>
          </select>
        </div>
        <div
          className={`schedule-health ${scheduleWarnings.length ? "warning" : "ok"}`}
        >
          <b>
            {scheduleWarnings.length
              ? `${scheduleWarnings.length} schedule conflict${scheduleWarnings.length === 1 ? "" : "s"}`
              : "Schedule checked — no conflicts"}
          </b>
          {scheduleWarnings.slice(0, 5).map((warning) => (
            <small key={warning}>{warning}</small>
          ))}
        </div>
        {filtered.map((m) => (
          <MatchCard
            key={m.id}
            match={m}
            teams={teams.data}
            editable
            onChanged={matches.load}
            onEdit={() => setEditing(m)}
            onDelete={async () => {
              await api(`/matches/${m.id}`, { method: "DELETE" });
              toast.success("Match deleted");
              matches.load();
            }}
          />
        ))}
        <Modal
          title={editing?.id ? "Edit match" : "Add match"}
          open={editing !== undefined}
          onOpenChange={(v) => !v && setEditing(undefined)}
        >
          <form
            key={editing?.id || "new-match"}
            className="portal-form"
            onSubmit={save}
          >
            <Field
              label="Home team"
              name="home_team_id"
              children={
                <select
                  name="home_team_id"
                  defaultValue={editing?.home_team_id}
                  required
                >
                  <option value="">Choose team</option>
                  {teams.data.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              }
            />
            <Field
              label="Away team"
              name="away_team_id"
              children={
                <select
                  name="away_team_id"
                  defaultValue={editing?.away_team_id}
                  required
                >
                  <option value="">Choose team</option>
                  {teams.data.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              }
            />
            <Field
              label="Status"
              name="status"
              children={
                <select
                  name="status"
                  defaultValue={editing?.status || "scheduled"}
                >
                  <option value="scheduled">Scheduled</option>
                  <option value="live">Live</option>
                  <option value="finished">Finished</option>
                </select>
              }
            />
            <Field
              label="Group"
              name="group_id"
              defaultValue={editing?.group_id || "A"}
            />
            <Field
              label="Court"
              name="court"
              defaultValue={editing?.court || "Court 1"}
              required
            />
            <Field
              label="Match date"
              name="match_date"
              type="date"
              defaultValue={editing?.match_date}
              required
            />
            <Field
              label="Start time"
              name="start_time"
              type="time"
              defaultValue={editing?.start_time}
            />
            <Field
              label="Referee 1"
              name="referee_1"
              children={
                <select
                  name="referee_1"
                  defaultValue={editing?.referee_ids?.[0]}
                  required
                >
                  <option value="">Choose referee</option>
                  {refs.data.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>
              }
            />
            <Field
              label="Referee 2"
              name="referee_2"
              children={
                <select
                  name="referee_2"
                  defaultValue={editing?.referee_ids?.[1]}
                  required
                >
                  <option value="">Choose referee</option>
                  {refs.data.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>
              }
            />
            <p className="portal-field wide score-note">
              Scores are changed by recording goals and selecting the scorer.
            </p>
            <FormButtons busy={false} onCancel={() => setEditing(undefined)} />
          </form>
        </Modal>
      </section>
    </>
  );
}
const teamName = (teams: Row[], id: string) =>
  teams.find((t) => t.id === id)?.name || id;
export function MatchCard({
  match,
  teams,
  editable = false,
  onChanged,
  onEdit,
  onDelete,
  showScoreboardControls = false,
  durationMinutes = 20,
  halftimeMinutes = 5,
}: {
  match: Row;
  teams: Row[];
  editable?: boolean;
  onChanged: () => void;
  onEdit?: () => void;
  onDelete?: () => Promise<void>;
  showScoreboardControls?: boolean;
  durationMinutes?: number;
  halftimeMinutes?: number;
}) {
  const [busy, setBusy] = useState(false),
    [goalTeam, setGoalTeam] = useState<string | null>(null),
    [players, setPlayers] = useState<Row[]>([]),
    [events, setEvents] = useState<Row[]>([]),
    [incidentEvents, setIncidentEvents] = useState<Row[]>([]),
    [playerId, setPlayerId] = useState(""),
    [incidentOpen, setIncidentOpen] = useState(false),
    [incidentType, setIncidentType] = useState("CARD"),
    [incidentTeam, setIncidentTeam] = useState(""),
    [incidentPlayer, setIncidentPlayer] = useState(""),
    [incidentDetails, setIncidentDetails] = useState(""),
    [timerRunning, setTimerRunning] = useState(Boolean(match.clock_running)),
    [seconds, setSeconds] = useState(() => {
      const [minutes = "20", secs = "0"] = String(match.clock || "20:00").split(
        ":",
      );
      return Number(minutes) * 60 + Number(secs);
    });
  async function loadGoals() {
    try {
      const [goals, incidents] = await Promise.all([
        api(`/goal-events/${match.id}`),
        api(`/match-events/${match.id}`),
      ]);
      setEvents(goals);
      setIncidentEvents(incidents);
    } catch {
      setEvents([]);
      setIncidentEvents([]);
    }
  }
  useEffect(() => {
    loadGoals();
  }, [match.id]);
  const savedSeconds = useCallback(() => {
    const [minutes = "20", secs = "0"] = String(match.clock || "20:00").split(
      ":",
    );
    const base = Number(minutes) * 60 + Number(secs);
    return match.clock_running && match.clock_started_at
      ? Math.max(
          0,
          base -
            Math.floor(
              (Date.now() - new Date(match.clock_started_at).getTime()) / 1000,
            ),
        )
      : base;
  }, [match.clock, match.clock_running, match.clock_started_at]);
  useEffect(() => {
    setTimerRunning(Boolean(match.clock_running));
    setSeconds(savedSeconds());
  }, [
    match.id,
    match.clock,
    match.clock_running,
    match.clock_started_at,
    savedSeconds,
  ]);
  useEffect(() => {
    if (!timerRunning) return;
    const timer = setInterval(
      () => setSeconds((value) => (value > 0 ? value - 1 : 0)),
      1000,
    );
    return () => clearInterval(timer);
  }, [timerRunning]);
  const clockText = `${Math.floor(seconds / 60)
    .toString()
    .padStart(2, "0")}:${(seconds % 60).toString().padStart(2, "0")}`;
  const adjustClock = (delta: number) => {
    const next = Math.max(0, seconds + delta);
    setSeconds(next);
    update({
      clock: `${Math.floor(next / 60)
        .toString()
        .padStart(2, "0")}:${(next % 60).toString().padStart(2, "0")}`,
      clock_running: 0,
      clock_started_at: null,
    });
  };
  async function update(changes: Row) {
    setBusy(true);
    try {
      await api(`/matches/${match.id}`, {
        method: "PUT",
        body: JSON.stringify({ ...changes, version: match.version }),
      });
      toast.success("Match updated live");
      onChanged();
    } catch (e: unknown) {
      toast.error(errorMessage(e));
      onChanged();
    } finally {
      setBusy(false);
    }
  }
  async function openGoal(teamId: string) {
    setGoalTeam(teamId);
    setPlayerId("");
    try {
      const rows = await api(`/delegation?matchId=${encodeURIComponent(match.id)}`);
      setPlayers(
        rows.filter((p: Row) => p.team_id === teamId && p.role === "PLAYER"),
      );
    } catch (e: unknown) {
      toast.error(errorMessage(e));
    }
  }
  async function addGoal() {
    if (!goalTeam || !playerId) return;
    setBusy(true);
    try {
      const result = await api("/goal-events", {
        method: "POST",
        body: JSON.stringify({
          match_id: match.id,
          team_id: goalTeam,
          player_id: playerId,
          period: match.period,
          clock: match.clock,
        }),
      });
      toast.success(`Goal recorded for ${result.player_name}`);
      setGoalTeam(null);
      await loadGoals();
      onChanged();
    } catch (e: unknown) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function removeGoal(teamId: string) {
    const latest = [...events].reverse().find((e) => e.team_id === teamId);
    if (!latest) return toast.error("No player-linked goal to remove");
    setBusy(true);
    try {
      await api(`/goal-events/${latest.id}`, { method: "DELETE" });
      toast.success("Goal removed");
      await loadGoals();
      onChanged();
    } catch (e: unknown) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function openIncident() {
    setIncidentOpen(true);
    setIncidentType("CARD");
    setIncidentTeam(match.home_team_id);
    setIncidentPlayer("");
    setIncidentDetails("");
    try {
      setPlayers(await api(`/delegation?matchId=${encodeURIComponent(match.id)}`));
    } catch (error: unknown) {
      toast.error(errorMessage(error));
    }
  }
  async function addIncident() {
    setBusy(true);
    try {
      await api("/match-events", {
        method: "POST",
        body: JSON.stringify({
          match_id: match.id,
          team_id: incidentTeam || null,
          player_id: incidentPlayer || null,
          type: incidentType,
          period: match.period,
          clock: match.clock,
          details: incidentDetails,
        }),
      });
      toast.success(`${incidentType.toLowerCase()} recorded`);
      setIncidentOpen(false);
      await loadGoals();
    } catch (error: unknown) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  async function downloadReport() {
    let referees: Row[] = [];
    try {
      referees = await api("/referees");
    } catch {}
    const escape = (value: unknown) =>
        String(value ?? "").replace(
          /[&<>"']/g,
          (char) =>
            ({
              "&": "&amp;",
              "<": "&lt;",
              ">": "&gt;",
              '"': "&quot;",
              "'": "&#39;",
            })[char] || char,
        ),
      home = teamName(teams, match.home_team_id),
      away = teamName(teams, match.away_team_id),
      rows: ReportEvent[] = [
        ...events.map((event) => ({
          ...event,
          type: "GOAL",
          details: event.player_name,
        })),
        ...incidentEvents,
      ] as ReportEvent[],
      sortedRows = rows.sort((a, b) =>
        String(a.created_at).localeCompare(String(b.created_at)),
      ),
      officialNames = (match.referee_ids || [])
        .map(
          (id: string) =>
            referees.find((referee) => referee.id === id)?.name || id,
        )
        .join(" · "),
      html = `<!doctype html><html><head><meta charset="utf-8"><title>${escape(home)} vs ${escape(away)}</title><style>body{font:16px Arial;max-width:850px;margin:40px auto;color:#17131a}h1{color:#ec4899}.score{font-size:32px;font-weight:800}table{width:100%;border-collapse:collapse;margin-top:28px}th,td{padding:10px;border-bottom:1px solid #ddd;text-align:left}</style></head><body><h1>PCF BATTLE · Match report</h1><h2>${escape(home)} vs ${escape(away)}</h2><p class="score">${match.home_score} — ${match.away_score}</p><p>${escape(match.match_date ? `${fmtDate(match.match_date)} · ` : "")}${escape(match.start_time || "TBD")} · ${escape(match.court)} · ${escape(match.status)}</p><p><strong>Referees:</strong> ${escape(officialNames || "Not assigned")}</p><table><thead><tr><th>Time</th><th>Type</th><th>Team / player</th><th>Details</th></tr></thead><tbody>${sortedRows.map((event) => `<tr><td>${escape(event.clock || "—")}</td><td>${escape(event.type)}</td><td>${escape(event.team_name || "—")}${event.player_name ? ` · ${escape(event.player_name)}` : ""}</td><td>${escape(event.details || "")}</td></tr>`).join("")}</tbody></table></body></html>`,
      url = URL.createObjectURL(new Blob([html], { type: "text/html" })),
      link = document.createElement("a");
    link.href = url;
    link.download = `match-report-${home}-${away}.html`.replace(
      /[^a-z0-9_.-]+/gi,
      "-",
    );
    link.click();
    URL.revokeObjectURL(url);
  }
  return (
    <article className={`match ${match.status}`}>
      <div className="meta">
        <Badge>{match.status}</Badge>
        <span>
          {match.match_date ? `${fmtDate(match.match_date)} · ` : ""}
          {match.start_time || "TBD"} · {match.court}
        </span>
        <span>Group {match.group_id}</span>
        <span className="match-referees">
          Referees:{" "}
          {(match.referee_names || []).length
            ? match.referee_names.join(" · ")
            : "Not assigned"}
        </span>
      </div>
      <div className="versus">
        <div>
          <TeamMark team={teams.find((t) => t.id === match.home_team_id)} />
          <b>{teamName(teams, match.home_team_id)}</b>
        </div>
        <strong>
          {match.home_score}
          <i>—</i>
          {match.away_score}
        </strong>
        <div>
          <b>{teamName(teams, match.away_team_id)}</b>
          <TeamMark team={teams.find((t) => t.id === match.away_team_id)} />
        </div>
      </div>
      {editable && !match.confirmed && (
        <>
          {showScoreboardControls && (
            <div className="match-clock-controls">
              <strong>{clockText}</strong>
              <button
                className="btn small"
                disabled={busy || seconds === 0}
                onClick={async () => {
                  if (timerRunning) {
                    setTimerRunning(false);
                    await update({
                      clock: clockText,
                      clock_running: 0,
                      clock_started_at: null,
                    });
                  } else {
                    setTimerRunning(true);
                    await update({
                      status: "live",
                      clock: clockText,
                      clock_running: 1,
                      clock_started_at: new Date().toISOString(),
                    });
                  }
                }}
              >
                {timerRunning ? "Pause" : "Start clock"}
              </button>
              <button
                className="btn small"
                disabled={timerRunning}
                onClick={() => adjustClock(-10)}
              >
                −10 sec
              </button>
              <button
                className="btn small"
                disabled={timerRunning}
                onClick={() => adjustClock(10)}
              >
                +10 sec
              </button>
              <button
                className="btn small"
                disabled={timerRunning}
                onClick={() => {
                  const next = prompt("Set time (MM:SS)", clockText);
                  if (next && /^\d{1,2}:[0-5]\d$/.test(next)) {
                    const [m, s] = next.split(":").map(Number);
                    setSeconds(m * 60 + s);
                    update({
                      clock: `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`,
                      clock_running: 0,
                      clock_started_at: null,
                    });
                  }
                }}
              >
                Set time
              </button>
              <Confirm title="Reset match clock?" text={timerRunning ? "The running match will be stopped and the clock reset to 15:00." : "Reset the match clock to 15:00?"} onConfirm={() => { setTimerRunning(false); setSeconds(900); void update({ clock: "15:00", clock_running: 0, clock_started_at: null }); }}><button type="button" className="btn small" disabled={busy}>Reset clock</button></Confirm>
              <select
                aria-label="Match period"
                value={match.period || "1st half"}
                onChange={(event) => {
                  const period = event.target.value;
                  if (period === "Half-time") {
                    setTimerRunning(false);
                    setSeconds(halftimeMinutes * 60);
                    update({
                      period,
                      clock: `${String(halftimeMinutes).padStart(2, "0")}:00`,
                      clock_running: 0,
                      clock_started_at: null,
                    });
                  } else if (period === "2nd half") {
                    setTimerRunning(false);
                    setSeconds(durationMinutes * 60);
                    update({
                      period,
                      clock: `${String(durationMinutes).padStart(2, "0")}:00`,
                      clock_running: 0,
                      clock_started_at: null,
                    });
                  } else update({ period });
                }}
              >
                <option value="1st half">1st half</option>
                <option value="Half-time">Half-time</option>
                <option value="2nd half">2nd half</option>
                <option value="Extra time">Extra time</option>
              </select>
            </div>
          )}
          <div className="scoretools">
            <div className="status-actions">
              <button
                disabled={busy}
                onClick={() => update({ status: "scheduled" })}
              >
                Scheduled
              </button>
              <button
                disabled={busy}
                onClick={() => update({ status: "live" })}
              >
                Live
              </button>
              <Confirm
                title="Finish match and lock result"
                text="Confirm and lock this match? Further changes will require an admin password."
                onConfirm={async () => {
                  setTimerRunning(false);
                  await update({
                    status: "finished",
                    clock: clockText,
                    clock_running: 0,
                    clock_started_at: null,
                  });
                  await api(`/matches/${match.id}/confirm`, { method: "POST" });
                  onChanged();
                }}
              >
                <button disabled={busy}>Finish</button>
              </Confirm>
            </div>
            <div>
              <button
                disabled={busy || match.home_score < 1}
                aria-label="Remove latest home goal"
                onClick={() => removeGoal(match.home_team_id)}
              >
                <Minus />
              </button>              <button
                disabled={busy}                aria-label="Record home goal"
                onClick={() => openGoal(match.home_team_id)}              >
                <Plus />              </button>
              <small>HOME</small>              <button
                disabled={busy || match.away_score < 1}                aria-label="Remove latest away goal"
                onClick={() => removeGoal(match.away_team_id)}              >
                <Minus />              </button>
              <button                disabled={busy}
                aria-label="Record away goal"                onClick={() => openGoal(match.away_team_id)}
              >                <Plus />
              </button>
              {onEdit && (
                <button className="text-action" onClick={onEdit}>
                  Edit
                </button>
              )}
              <button className="text-action" onClick={openIncident}>
                Card / penalty
              </button>
              <button className="text-action" onClick={downloadReport}>
                <Download /> Report
              </button>
              {onDelete && (
                <Confirm
                  title="Delete match"
                  text="Delete this match permanently?"
                  onConfirm={onDelete}
                >
                  <button className="text-action danger-link">Delete</button>
                </Confirm>
              )}
            </div>
          </div>
          {events.length > 0 && (
            <div className="goal-history">
              <b>Goals</b>
              {events.map((e) => (
                <span key={e.id}>
                  <strong>{e.player_name}</strong>
                  <small>
                    {e.team_name}
                    {e.player_number ? ` · #${e.player_number}` : ""}
                    {e.clock ? ` · ${e.clock}` : ""}
                  </small>
                </span>
              ))}
            </div>
          )}
          {incidentEvents.length > 0 && (
            <div className="goal-history incident-history">
              <b>Cards, penalties and notes</b>
              {incidentEvents.map((event) => (
                <span key={event.id}>
                  <strong>
                    {event.type} ·{" "}
                    {event.player_name || event.team_name || "Match"}
                  </strong>
                  <small>
                    {event.clock || "—"}
                    {event.details ? ` · ${event.details}` : ""}
                  </small>
                  <button
                    aria-label="Delete event"
                    onClick={async () => {
                      await api(`/match-events/${event.id}`, {
                        method: "DELETE",
                      });
                      loadGoals();
                    }}
                  >
                    <Trash2 />
                  </button>
                </span>
              ))}
            </div>
          )}
        </>
      )}
      {match.confirmed && (
        <div className="match-lock">
          <b>Confirmed result — locked</b>
          {editable && (
            <button
              className="btn small"
              onClick={async () => {
                const password = prompt(
                  "Enter the admin password to unlock this match",
                );
                if (!password) return;
                try {
                  await api(`/matches/${match.id}/unlock`, {
                    method: "POST",
                    body: JSON.stringify({ password }),
                  });
                  toast.success("Match unlocked");
                  onChanged();
                } catch (error: unknown) {
                  toast.error(errorMessage(error));
                }
              }}
            >
              Unlock with admin password
            </button>
          )}
        </div>
      )}
      {!editable && (
        <button className="btn small" onClick={downloadReport}>
          <Download /> Download match report
        </button>
      )}
      <Modal
        title="Who scored?"
        open={goalTeam !== null}
        onOpenChange={(v) => !v && setGoalTeam(null)}
      >
        <p>
          Select the player who scored for {teamName(teams, goalTeam || "")}.
          The score and player statistics update together.
        </p>
        <label className="portal-field">
          <span>Goalscorer</span>
          <select
            value={playerId}
            onChange={(e) => setPlayerId(e.target.value)}
          >
            <option value="">Choose a player</option>
            {players.map((p) => (
              <option key={p.id} value={p.id}>
                {p.number ? `#${p.number} · ` : ""}
                {p.name}
              </option>
            ))}
          </select>
        </label>
        {!players.length && (
          <p className="formerror">
            No players are registered for this team yet.
          </p>
        )}
        <div className="form-actions">
          <button className="btn" onClick={() => setGoalTeam(null)}>
            Cancel
          </button>
          <button
            className="btn primary"
            disabled={busy || !playerId}
            onClick={addGoal}
          >
            {busy ? "Saving…" : "Record goal"}
          </button>
        </div>
      </Modal>
      <Modal
        title="Record card, penalty or note"
        open={incidentOpen}
        onOpenChange={setIncidentOpen}
      >
        <div className="portal-form">
          <Field
            label="Event"
            name="incident_type"
            children={
              <select
                value={incidentType}
                onChange={(event) => setIncidentType(event.target.value)}
              >
                <option value="CARD">Card</option>
                <option value="PENALTY">Penalty</option>
                <option value="NOTE">Match note</option>
              </select>
            }
          />
          <Field
            label="Team"
            name="incident_team"
            children={
              <select
                value={incidentTeam}
                onChange={(event) => {
                  setIncidentTeam(event.target.value);
                  setIncidentPlayer("");
                }}
              >
                <option value="">Match-wide</option>
                <option value={match.home_team_id}>
                  {teamName(teams, match.home_team_id)}
                </option>
                <option value={match.away_team_id}>
                  {teamName(teams, match.away_team_id)}
                </option>
              </select>
            }
          />
          <Field
            label="Player (optional)"
            name="incident_player"
            children={
              <select
                value={incidentPlayer}
                onChange={(event) => setIncidentPlayer(event.target.value)}
              >
                <option value="">No player</option>
                {players
                  .filter(
                    (player) =>
                      !incidentTeam || player.team_id === incidentTeam,
                  )
                  .map((player) => (
                    <option value={player.id} key={player.id}>
                      {player.number ? `#${player.number} · ` : ""}
                      {player.name}
                    </option>
                  ))}
              </select>
            }
          />
          <Field
            label="Details"
            name="incident_details"
            children={
              <textarea
                rows={3}
                value={incidentDetails}
                onChange={(event) => setIncidentDetails(event.target.value)}
                placeholder="Reason or additional information"
              />
            }
          />
          <div className="form-actions">
            <button className="btn" onClick={() => setIncidentOpen(false)}>
              Cancel
            </button>
            <button
              className="btn primary"
              disabled={busy}
              onClick={addIncident}
            >
              {busy ? "Saving…" : "Record event"}
            </button>
          </div>
        </div>
      </Modal>
    </article>
  );
}

function Delegation({
  refresh,
  admin = false,
}: {
  refresh: number;
  admin?: boolean;
}) {
  const members = useData("/delegation", refresh),
    teams = useData("/teams", refresh),
    finance = useData<Row>("/finance", refresh),
    [editing, setEditing] = useState<Row | null | undefined>(undefined),
    [viewing, setViewing] = useState<Row | null>(null),
    [team, setTeam] = useState("all"),
    [memberType, setMemberType] = useState<
      "PLAYER" | "COACH" | "STAFF" | "TEAM_MANAGER" | "ASSISTANT" | ""
    >(""),
    [memberStep, setMemberStep] = useState(1),
    [privacyConsent, setPrivacyConsent] = useState(false),
    [photoConsent, setPhotoConsent] = useState(false),
    [assigningAssistantId, setAssigningAssistantId] = useState<string | null>(null),
    [busy, setBusy] = useState(false),
    [memberStepValid, setMemberStepValid] = useState(false),
    [memberRevision, setMemberRevision] = useState(0);
  const saveLock = useRef(false);
  const memberFormRef = useRef<HTMLFormElement>(null);
  const dobInputRef = useRef<HTMLInputElement>(null);
  const consentStep = admin ? 5 : 4;
  const photoStep = consentStep + 1;
  const notesStep = photoConsent ? photoStep + 1 : photoStep;
  const totalMemberSteps = notesStep;
  const memberWizardSteps = [
    ...(admin ? [{ step: 1, label: "Team" }] : []),
    { step: admin ? 2 : 1, label: "Full name" },
    { step: admin ? 3 : 2, label: "Date of birth" },
    { step: admin ? 4 : 3, label: "Member type" },
    { step: consentStep, label: "Consent" },
    ...(photoConsent ? [{ step: photoStep, label: "Photo" }] : []),
    { step: notesStep, label: "Notes" },
  ];
  function readMemberStepValidity() {
    const form = memberFormRef.current;
    if (!form) return;
    const value = (name: string) => String(new FormData(form).get(name) || "").trim();
    const effectiveStep = memberStep;
    const photoInput = form.elements.namedItem("photo_file") as HTMLInputElement | null;
    let valid = true;
    if (effectiveStep === 1 && admin) valid = Boolean(value("team_id"));
    if (effectiveStep === (admin ? 2 : 1)) valid = Boolean(value("name"));
    if (effectiveStep === (admin ? 3 : 2)) valid = Boolean(value("dob"));
    if (effectiveStep === (admin ? 4 : 3)) valid = Boolean(value("role")) && (memberType !== "PLAYER" || Boolean(value("number")));
    if (effectiveStep === consentStep) valid = true;
    if (photoConsent && effectiveStep === photoStep) valid = Boolean(editing?.photo || photoInput?.files?.length);
    if (effectiveStep === notesStep) valid = true;
    setMemberStepValid(valid);
  }
  useEffect(() => { readMemberStepValidity(); }, [memberStep, memberType, editing, memberRevision, photoConsent]);
  const shown = members.data.filter(
      (m) =>
        (team === "all" || m.team_id === team) &&
        m.role !== "REFEREE" &&
        m.member_type !== "REFEREE",
    ),
    players = shown.filter((m) => String(m.member_type || m.role).toUpperCase() === "PLAYER"),
    assistants = shown.filter((m) => String(m.member_type || m.role).toUpperCase() === "ASSISTANT"),
    unassignedAssistants = assistants.filter((m) => Number(m.assistant_unassigned || 0) === 1),
    otherMembers = Math.max(0, shown.length - players.length - assistants.length);
  const localParts = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Brussels", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const brusselsToday = localParts.find((part) => part.type === "year")?.value + "-" + localParts.find((part) => part.type === "month")?.value + "-" + localParts.find((part) => part.type === "day")?.value;
  const currentTeamId = admin ? (team === "all" ? "" : team) : String(teams.data[0]?.id || "");
  const currentTeamRow = teams.data.find((item: Row) => String(item.id) === currentTeamId);
  const currentWorkflow = (finance.data?.team_summaries || []).find((item: Row) => String(item.team_id) === currentTeamId) || {};
  const assistantReviewRequired = Boolean(currentWorkflow.assistant_review_required);
  const delegationStatus = String(currentTeamRow?.delegation_status || "DRAFT");
  const positionsLocked = (teamId: string) => {
    if (admin) return false;
    const record = teams.data.find((item: Row) => String(item.id) === teamId);
    return String(record?.delegation_status || "DRAFT") !== "DRAFT" ||
      (brusselsToday > "2027-02-15" && !record?.delegation_reopened_at);
  };
  const assistantDetailsLocked = (teamId: string) => !admin && brusselsToday > "2027-04-01";
  const canEditMember = (member: Row) => {
    if (admin) return true;
    const type = String(member.member_type || member.role).toUpperCase();
    if (type === "ASSISTANT" && assistantDetailsLocked(String(member.team_id))) return false;
    if (!positionsLocked(String(member.team_id))) return true;
    return type === "ASSISTANT";
  };
  const currentTeamLocked = Boolean(currentTeamId && positionsLocked(currentTeamId));
  const displayMemberValue = (value: unknown) => {
    const text = String(value ?? "").trim();
    return text || "Not provided";
  };
  const memberTypeLabel = (member: Row) => {
    const type = String(member.member_type || member.role || "").toUpperCase();
    if (type === "PLAYER") return "Player";
    if (type === "COACH") return "Coach";
    if (type === "TEAM_MANAGER") return "Team manager";
    if (type === "ASSISTANT") return "Assistant";
    if (type === "STAFF") return "Staff";
    return type ? type.replace(/_/g, " ") : "Not provided";
  };
  const playerRoleLabel = (role: unknown) => {
    switch (String(role || "").toUpperCase()) {
      case "KEEPER": return "Goalkeeper";
      case "T_STICK": return "T-stick";
      case "HANDSTICK": return "Handstick";
      default: return displayMemberValue(role);
    }
  };
  const assistantPlayer = viewing?.assistant_player_id
    ? members.data.find((member: Row) => String(member.id) === String(viewing.assistant_player_id))
    : undefined;
  const portraitDownloadName = viewing?.photo
    ? `${String(viewing.name || "member").trim().replace(/[^a-z0-9_-]+/gi, "-") || "member"}-portrait.${(String(viewing.photo).match(/\.(jpg|jpeg|png|webp|gif)(?:[?#]|$)/i)?.[1] || "jpg").toLowerCase()}`
    : "member-portrait.jpg";
  const memberDetails = viewing ? [
    ...(admin ? [{ label: "Team", value: teamName(teams.data, viewing.team_id) }] : []),
    { label: "Full name", value: displayMemberValue(viewing.name) },
    { label: "Date of birth", value: viewing.dob ? fmtDate(viewing.dob) : "Not provided" },
    { label: "Member type", value: memberTypeLabel(viewing) },
    ...(String(viewing.member_type || viewing.role || "").toUpperCase() === "PLAYER" ? [
      { label: "Playing role", value: playerRoleLabel(viewing.player_role) },
      { label: "Shirt number", value: viewing.number !== null && viewing.number !== undefined && String(viewing.number).trim() ? `#${viewing.number}` : "Not provided" },
      { label: "Classification points", value: displayMemberValue(viewing.classification_points) },
    ] : []),
    ...(String(viewing.member_type || viewing.role || "").toUpperCase() === "ASSISTANT" ? [
      { label: "Linked player", value: displayMemberValue(assistantPlayer?.name) },
    ] : []),
    { label: "Privacy consent", value: Number(viewing.privacy_consent ?? 0) === 1 ? "Granted" : "Not granted" },
    { label: "Photo publication consent", value: Number(viewing.photo_consent ?? 0) === 1 ? "Granted" : "Not granted" },
    { label: "Portrait photo", value: viewing.photo ? "Uploaded" : "Not uploaded" },
    { label: "Dietary requirements or allergies", value: displayMemberValue(viewing.dietary), wide: true },
    { label: "Accessibility needs", value: displayMemberValue(viewing.accessibility_needs), wide: true },
    { label: "Notes", value: displayMemberValue(viewing.notes), wide: true },
  ] : [];
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (saveLock.current || busy) return;
    const formData = new FormData(e.currentTarget);
    const photoConsentGranted = String(formData.get("photo_consent") || "0") === "1";
    const submittedPortrait = formData.get("photo_file");
    if (
      photoConsentGranted &&
      !editing?.photo &&
      (!(submittedPortrait instanceof File) || submittedPortrait.size === 0)
    ) {
      toast.error("Add a portrait photo or change photo publication consent to Not granted.");
      return;
    }
    saveLock.current = true;
    setBusy(true);
    const b: any = Object.fromEntries(formData);
    // Keep the controlled member-type selector as the single source of truth.
    b.role = memberType;
    b.member_type = memberType;
    b.assistant_unassigned = assigningAssistantId ? 0 : Number(editing?.assistant_unassigned || 0);
    const portraitFile = b.photo_file;
    delete b.photo_file;
    if (memberType === "PLAYER") {
      if (b.number) b.number = Number(b.number);
      else b.number = null;
    } else {
      delete b.number;
      delete b.classification_points;
    }
    try {
      if (!photoConsentGranted) {
        b.photo = null;
      } else if (portraitFile instanceof File && portraitFile.size) {
        b.photo = (await uploadFile(portraitFile)).url;
      } else if (editing?.photo) {
        b.photo = editing.photo;
      }
      editing?.id
        ? await api(`/delegation/${editing.id}`, {
            method: "PUT",
            body: JSON.stringify(b),
          })
        : await api("/delegation", { method: "POST", body: JSON.stringify(b) });
      toast.success(
        b.role === "PLAYER"
          ? "Member saved and added to the team selection"
          : "Delegation member saved",
      );
      setEditing(undefined);
      setAssigningAssistantId(null);
      members.load();
      teams.load();
    } catch (e: unknown) {
      toast.error(errorMessage(e));
    } finally {
      saveLock.current = false;
      setBusy(false);
    }
  }

  function startAddingMember(type: typeof memberType = "") {
    setMemberType(type);
    setPrivacyConsent(false);
    setPhotoConsent(false);
    setAssigningAssistantId(null);
    setMemberStep(1);
    setEditing(null);
  }
  async function addUnassignedAssistant(targetTeamId = currentTeamId) {
    if (!targetTeamId) { toast.error("Choose a team first"); return; }
    setBusy(true);
    try {
      await api("/delegation", {
        method: "POST",
        body: JSON.stringify({ team_id: targetTeamId, name: "Unassigned Assistant", role: "ASSISTANT", member_type: "ASSISTANT", assistant_unassigned: 1 }),
      });
      toast.success("Unassigned assistant position added");
      await Promise.all([members.load(), teams.load()]);
    } catch (error: unknown) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  async function updateFinalDelegation(teamId: string, action: "approve" | "reopen" | "submit") {
    try {
      await api("/delegation/final-list", {
        method: "POST",
        body: JSON.stringify({ team_id: teamId, action: action === "submit" ? undefined : action }),
      });
      toast.success(action === "approve" ? "Final Delegation List approved" : action === "reopen" ? "Delegation reopened" : "Final Delegation List submitted");
      await Promise.all([members.load(), teams.load()]);
    } catch (error: unknown) {
      toast.error(errorMessage(error));
    }
  }
  return (
    <section className="panel">
      <div className="panelhead">
        <div>
          <h3>{admin ? "Delegation members" : "Your delegation"}</h3>
          <small>{shown.length} / 16 delegation positions · {players.length} / 8 players · {unassignedAssistants.length} unassigned assistants</small>
        </div>
        <div className="row-actions delegation-actions">
          <button className="btn primary" disabled={currentTeamLocked || shown.length >= 16 || (admin && !currentTeamId)} title={currentTeamLocked ? "Positions are locked after the Final Delegation List is submitted." : undefined} onClick={() => startAddingMember()}>
            <Plus /> Add member
          </button>
          <button className="btn" disabled={currentTeamLocked || shown.length >= 16 || players.length >= 8 || (admin && !currentTeamId)} onClick={() => startAddingMember("PLAYER")}>Add Player</button>
          <button className="btn" disabled={currentTeamLocked || shown.length >= 16 || (admin && !currentTeamId)} onClick={() => startAddingMember("ASSISTANT")}>Add Assistant</button>
          <button className="btn" disabled={currentTeamLocked || shown.length >= 16 || (admin && !currentTeamId) || busy} onClick={() => void addUnassignedAssistant()} title={currentTeamLocked ? "Assistant positions are locked after the Final Delegation List is submitted." : undefined}>Add Unassigned Assistant</button>
        </div>
      </div>
      {(!admin || currentTeamRow) && (
        <div className="team-payment-breakdown payment-summary delegation-summary">
          <article><small>Total delegation members</small><b>{shown.length} / 16</b><span>{Math.max(0, 16 - shown.length)} positions available</span></article>
          <article><small>Players</small><b>{players.length} / 8</b><span>Player positions</span></article>
          <article><small>Assigned assistants</small><b>{assistants.length - unassignedAssistants.length}</b><span>Personal details entered</span></article>
          <article><small>Unassigned assistants</small><b>{unassignedAssistants.length}</b><span>Positions reserved</span></article>
          <article><small>Other members</small><b>{otherMembers}</b><span>Coaches and other roles</span></article>
        </div>
      )}
      {!admin && (
        <div className={"review-status-banner " + (delegationStatus === "CONFIRMED" ? "success" : delegationStatus === "PENDING_APPROVAL" ? "warning" : "")}>
          <strong>{delegationStatus === "CONFIRMED" ? "Final Delegation List approved" : delegationStatus === "PENDING_APPROVAL" ? "Final Delegation List submitted" : "Final Delegation List due 15 February 2027"}</strong>
          <span>
            {delegationStatus === "CONFIRMED"
              ? "The delegation size and player list are locked. Assistant details can still be assigned, edited or replaced until 1 April 2027."
              : delegationStatus === "PENDING_APPROVAL"
                ? "The delegation size and positions are locked while PCF BATTLE reviews the list. Assistant details can still be completed or replaced until 1 April 2027."
                : currentTeamLocked
                  ? "The deadline has passed. Contact PCF BATTLE to request an exceptional reopening."
                  : "Submit your final number of members and players by this date. Assistant positions may remain unassigned until 1 April 2027."}
          </span>
          {delegationStatus === "DRAFT" && !currentTeamLocked && (
            <Confirm title="Submit Final Delegation List?" text="Submitting locks the delegation size, player list and assistant positions. Assistant details can still be assigned or updated until 1 April 2027." confirmLabel="Submit Final Delegation List" onConfirm={() => void updateFinalDelegation(currentTeamId, "submit")}>
              <button className="btn primary" disabled={!currentTeamId || shown.length === 0}>Submit Final Delegation List</button>
            </Confirm>
          )}
        </div>
      )}
      {unassignedAssistants.length > 0 && (
        <div className="review-status-banner warning">
          <strong>{brusselsToday > "2027-04-01" ? (admin ? "Assistant details need review" : "Assistant details deadline passed") : "Assistant details still needed"}</strong>
          <span>
            {brusselsToday > "2027-04-01"
              ? admin
                ? unassignedAssistants.length + " unassigned assistant position" + (unassignedAssistants.length === 1 ? "" : "s") + " need administrative review. Assign the assistant or update the details here."
                : unassignedAssistants.length + " assistant position" + (unassignedAssistants.length === 1 ? "" : "s") + " remain unassigned after the deadline. Contact PCF BATTLE to complete them."
              : "You have " + unassignedAssistants.length + " unassigned assistant positions. Please complete all assistant details by 1 April 2027."}
          </span>
        </div>
      )}
      {admin && assistantReviewRequired && !unassignedAssistants.length && (
        <div className="review-status-banner warning">
          <strong>Assistant details need review</strong>
          <span>One or more assistant records are incomplete after 1 April 2027. Review the assistant entries below.</span>
        </div>
      )}
      {admin && (
        <div className="filters">
          <select value={team} onChange={(e) => setTeam(e.target.value)}>
            <option value="all">All teams</option>
            {teams.data.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </div>
      )}
      {admin && (
        <section className="delegation-review-queue">
          <div className="panelhead"><div><h4>Final Delegation List review</h4><small>Approve submitted lists or reopen a confirmed delegation for an exception.</small></div></div>
          <div className="portal-table">
            {teams.data.filter((item: Row) => team === "all" || String(item.id) === team).map((item: Row) => {
              const teamMembers = members.data.filter((member: Row) => String(member.team_id) === String(item.id) && member.role !== "REFEREE" && member.member_type !== "REFEREE");
              const teamPlayers = teamMembers.filter((member: Row) => String(member.member_type || member.role).toUpperCase() === "PLAYER").length;
              const teamAssistants = teamMembers.filter((member: Row) => String(member.member_type || member.role).toUpperCase() === "ASSISTANT");
              const status = String(item.delegation_status || "DRAFT");
              return (
                <div className="portal-row" key={item.id}>
                  <span><b>{item.name}</b><small>{teamMembers.length} members · {teamPlayers} players · {teamAssistants.filter((member: Row) => Number(member.assistant_unassigned || 0) !== 1).length} assigned assistants · {teamAssistants.filter((member: Row) => Number(member.assistant_unassigned || 0) === 1).length} unassigned</small></span>
                  <Badge>{status.replaceAll("_", " ")}</Badge>
                  <div className="row-actions">
                    {status === "PENDING_APPROVAL" && <button className="btn primary" type="button" onClick={() => void updateFinalDelegation(String(item.id), "approve")}>Approve Final List</button>}
                    {["PENDING_APPROVAL", "CONFIRMED"].includes(status) && <button className="btn" type="button" onClick={() => void updateFinalDelegation(String(item.id), "reopen")}>Reopen delegation</button>}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}
      <div className="portal-table">
        {shown.map((m) => (
          <div className="portal-row member-row" key={m.id}>
            <span className="member-avatar">
              {m.name
                .split(" ")
                .map((x: string) => x[0])
                .join("")
                .slice(0, 2)}
            </span>
            <span>
              <b>{Number(m.assistant_unassigned || 0) === 1 ? "Unassigned Assistant" : m.name}</b>
              <small>
                {admin
                  ? teamName(teams.data, m.team_id)
                  : Number(m.assistant_unassigned || 0) === 1
                    ? "Assistant position reserved · details due 1 April 2027"
                    : m.dietary || "No dietary notes"}
              </small>
            </span>
            <span className="member-number">
              {String(m.member_type || m.role).toUpperCase() === "PLAYER" ? `#${m.number || "—"}` : ""}
            </span>
            <Badge>
              {Number(m.assistant_unassigned || 0) === 1
                ? brusselsToday > "2027-04-01" ? (admin ? "Review required" : "Awaiting review") : "Unassigned assistant"
                : String(m.member_type || m.role).toUpperCase() === "PLAYER"
                  ? "Player"
                  : String(m.member_type || m.role).toUpperCase() === "ASSISTANT"
                    ? "Assistant"
                    : m.member_type === "COACH" || m.staff_role === "HEAD_COACH" || m.staff_role === "ASSISTANT_COACH"
                      ? "Coach"
                      : "Staff"}
            </Badge>
            <div className="row-actions">
              <button type="button" aria-label={`View details for ${m.name}`} onClick={() => setViewing(m)}>View details</button>
              <button type="button" disabled={!canEditMember(m)} onClick={() => {
                const type = String(m.member_type || m.role).toUpperCase() === "PLAYER" ? "PLAYER" : String(m.member_type || m.role).toUpperCase() === "ASSISTANT" ? "ASSISTANT" : m.member_type === "COACH" ? "COACH" : "STAFF";
                setMemberType(type);
                setAssigningAssistantId(Number(m.assistant_unassigned || 0) === 1 ? String(m.id) : null);
                setPrivacyConsent(Number(m.privacy_consent ?? 0) === 1);
                setPhotoConsent(Number(m.photo_consent ?? 0) === 1);
                setMemberStep(1);
                setEditing(m);
              }}>
                {Number(m.assistant_unassigned || 0) === 1 ? "Assign Assistant" : String(m.member_type || m.role).toUpperCase() === "ASSISTANT" ? delegationStatus === "DRAFT" ? "Edit Assistant" : "Replace Assistant" : "Edit"}
              </button>
              <Confirm
                title="Remove member"
                text={`Remove ${Number(m.assistant_unassigned || 0) === 1 ? "this unassigned assistant position" : m.name} from the delegation?`}
                confirmLabel="Delete member"
                onConfirm={async () => {
                  await api(`/delegation/${m.id}`, { method: "DELETE" });
                  toast.success("Member removed");
                  await Promise.all([members.load(), teams.load()]);
                }}
              >
                <button className="danger-link" disabled={!admin && positionsLocked(String(m.team_id))}>Delete</button>
              </Confirm>
            </div>
          </div>
        ))}
      </div>
      {players.length > 0 && (
        <div className="automatic-selections">
          <div className="selection-complete">
            <h4>Team selection</h4>
            <small>
              Automatically includes every delegation member with the Player role.
            </small>
            <div>
              {players.map((p) => (
                <span key={p.id}>
                  <b>
                    {p.number ? `#${p.number} · ` : ""}
                    {p.name}
                  </b>
                  <small>{teamName(teams.data, p.team_id)}</small>
                </span>
              ))}
            </div>
          </div>
        </div>
      )}
      <Modal
        title={assigningAssistantId ? "Assign assistant" : editing?.id ? memberType === "ASSISTANT" ? "Edit assistant details" : "Edit member" : "Add member"}
        open={editing !== undefined}
        onOpenChange={(v) => { if (!v) { setEditing(undefined); setAssigningAssistantId(null); } }}
        className="member-editor-dialog"
      >
        <form ref={memberFormRef} className="portal-form wizard-form" onInput={() => { setMemberRevision((value) => value + 1); readMemberStepValidity(); }} onChange={() => { setMemberRevision((value) => value + 1); readMemberStepValidity(); }} onSubmit={save}>
          <p className="wizard-subtitle">{assigningAssistantId ? "Enter the details for this reserved assistant position. The existing delegation position will be kept." : editing?.id ? "Update this delegation member’s information." : "Add a member to your team delegation."}</p>
          <div className="wizard-topbar wizard-progress-bar" aria-label="Delegation member progress">
            {memberWizardSteps.map(({ step, label }, index) => (
              <button
                type="button"
                key={label}
                disabled={step > memberStep + 1 || (step === memberStep + 1 && !memberStepValid)}
                className={memberStep === step ? "active" : memberStep > step ? "complete" : ""}
                onClick={() => {
                  if (
                    step <= memberStep + 1 &&
                    (step !== 1 || admin) &&
                    (step <= memberStep || memberStepValid)
                  ) {
                    setMemberStep(step);
                  }
                }}
              >
                <span>{index + 1}</span>{label}
              </button>
            ))}
          </div>
          <div className="wizard-content">
            <div className="wizard-content-inner">
              <div className="wizard-question">
                <div className="wizard-question-icon"><UserRoundCog /></div>
                <h3>{admin && memberStep === 1 ? "Which team is this member joining?" : memberStep === (admin ? 2 : 1) ? "What is their full name?" : memberStep === (admin ? 3 : 2) ? "What is their date of birth?" : memberStep === (admin ? 4 : 3) ? "What is their member type?" : memberStep === consentStep ? "What permissions has this person given?" : photoConsent && memberStep === photoStep ? "Add a portrait photo" : "Add the relevant details"}</h3>
                <p>{memberStep === consentStep ? "Record both permissions for this individual. Their choices apply only to them." : "Enter the information for this team member."}</p>
              </div>
              {admin && <div hidden={memberStep !== 1}><Field label="Team" name="team_id" children={<select name="team_id" defaultValue={editing?.team_id || (team === "all" ? "" : team)} required><option value="">Choose team</option>{teams.data.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>} /></div>}
              <div hidden={memberStep !== (admin ? 2 : 1)}><Field label="Full name" name="name" defaultValue={assigningAssistantId ? "" : editing?.name} placeholder="e.g. John Doe" required /></div>
              <div hidden={memberStep !== (admin ? 3 : 2)}>
                <div className="portal-field member-date-field-wrapper">
                  <span id="delegation-member-dob-label">
                    Date of birth<i className="required-mark" aria-hidden="true">*</i>
                  </span>
                  <div className="member-date-field">
                    <input
                      ref={dobInputRef}
                      id="delegation-member-dob"
                      className="member-date-input"
                      name="dob"
                      type="date"
                      defaultValue={assigningAssistantId ? "" : editing?.dob || ""}
                      aria-labelledby="delegation-member-dob-label"
                      required
                    />
                    <button
                      type="button"
                      className="member-date-picker-button"
                      aria-label="Choose date of birth"
                      onClick={() => {
                        const input = dobInputRef.current;
                        if (!input) return;
                        try {
                          if (typeof input.showPicker === "function") {
                            input.showPicker();
                            return;
                          }
                        } catch {}
                        input.focus();
                        input.click();
                      }}
                    >
                      <CalendarDays aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </div>
              <div className={`wizard-member-fields wizard-member-fields-${memberType.toLowerCase() || "empty"}`} hidden={memberStep !== (admin ? 4 : 3)}>
                <label className="portal-field referee-type-field"><span>Member type<i className="required-mark" aria-hidden="true">*</i></span><select name="role" value={memberType} required onChange={(event) => { const next = event.target.value as typeof memberType; setMemberType(next); setMemberStepValid(false); setMemberRevision((value) => value + 1); }}><option value="">Choose member type</option><option value="PLAYER">Player</option><option value="COACH">Coach</option><option value="TEAM_MANAGER">Team Manager</option><option value="ASSISTANT">Assistant</option></select></label>
                <input type="hidden" name="member_type" value={memberType} />
                {memberType === "PLAYER" && <Field label="Playing role" name="player_role" children={<select name="player_role" defaultValue={editing?.player_role || "KEEPER"}><option value="KEEPER">Goalkeeper</option><option value="T_STICK">T-stick</option><option value="HANDSTICK">Handstick</option></select>} />}
                {memberType === "PLAYER" && <Field label="Shirt number" name="number" type="number" defaultValue={editing?.number} placeholder="e.g. 10" required />}
                {memberType === "ASSISTANT" && <Field label="Linked player (optional)" name="assistant_player_id" children={<select name="assistant_player_id" defaultValue={editing?.assistant_player_id || ""}><option value="">No linked player</option>{players.map((player) => <option key={player.id} value={player.id}>{player.name}</option>)}</select>} />}
                {memberType === "PLAYER" && <Field label="Classification points" name="classification_points" type="number" defaultValue={editing?.classification_points ?? ""} placeholder="e.g. 2.5" min={0.5} max={4.5} step={0.5} required />}
              </div>
              <div hidden={memberStep !== consentStep} className="wizard-consent-step">
                <div className="wizard-consent-grid">
                  <div className="wizard-consent-option">
                    <VisibilityField
                      label="Privacy consent"
                      name="privacy_consent"
                      defaultValue={Number(editing?.privacy_consent ?? 0)}
                      checked={privacyConsent}
                      onValueChange={setPrivacyConsent}
                      onLabel="Granted"
                      offLabel="Not granted"
                    />
                    <p className="wizard-consent-description">
                      This permission allows the organisation to display this member’s name and results in public tournament content, such as player lists and statistics where relevant.
                    </p>
                  </div>
                  <div className="wizard-consent-option">
                    <VisibilityField
                      label="Photo publication consent"
                      name="photo_consent"
                      defaultValue={Number(editing?.photo_consent ?? 0)}
                      checked={photoConsent}
                      onValueChange={setPhotoConsent}
                      onLabel="Granted"
                      offLabel="Not granted"
                    />
                    <p className="wizard-consent-description">
                      This permission allows the organisation to display this member’s portrait in public PCF Battle tournament content.
                    </p>
                  </div>
                </div>
              </div>
              <div hidden={memberStep !== photoStep || !photoConsent}>
                <Field
                  label="Portrait photo"
                  name="photo_file"
                  type="file"
                  required={photoConsent && !editing?.photo}
                />
                {editing?.photo && photoConsent && (
                  <p className="wizard-help">A portrait is already saved. Upload a new file only if you want to replace it.</p>
                )}
              </div>
              <div hidden={memberStep !== notesStep} className="wizard-final-fields">
                <label className="portal-field wide">
                  <span>Dietary requirements or allergies</span>
                  <textarea name="dietary" rows={2} defaultValue={editing?.dietary || ""} placeholder="Enter requirements, or write None if there are none" />
                </label>
                <label className="portal-field wide">
                  <span>Accessibility needs</span>
                  <textarea name="accessibility_needs" rows={3} defaultValue={editing?.accessibility_needs || ""} placeholder="Describe any arrangements needed, or write None if there are none" />
                </label>
                <Field label="Notes (optional)" name="notes" defaultValue={editing?.notes} placeholder="Add any relevant information" />
              </div>
            </div>
          </div>
          <div className="wizard-footer">
            <div className="wizard-footer-row">
              <div className="wizard-footer-back">
                {memberStep > 1 && <button type="button" className="btn" onClick={() => setMemberStep((step) => step - 1)}>Back</button>}
              </div>
              <div className="wizard-footer-next">
                {memberStep < totalMemberSteps ? <button type="button" className="btn primary" disabled={!memberStepValid} onClick={() => setMemberStep((step) => step + 1)}>Next</button> : <FormButtons busy={busy} onCancel={() => { setEditing(undefined); setAssigningAssistantId(null); }} />}
              </div>
            </div>
          </div>
        </form>
      </Modal>
      <Modal
        title="Member details"
        description={viewing ? `${viewing.name} · ${memberTypeLabel(viewing)}` : undefined}
        open={Boolean(viewing)}
        onOpenChange={(open) => !open && setViewing(null)}
        className="member-details-dialog"
      >
        {viewing && (
          <div className="member-details-overview">
            {viewing.photo && Number(viewing.photo_consent ?? 0) === 1 && (
              <div className="member-details-portrait">
                <img src={viewing.photo} alt={`Portrait of ${viewing.name}`} />
                <a className="btn" href={viewing.photo} download={portraitDownloadName}>
                  <Download aria-hidden="true" />
                  Download portrait
                </a>
              </div>
            )}
            <div className="review-detail-grid member-details-grid">
              {memberDetails.map((detail) => (
                <span className={detail.wide ? "wide" : undefined} key={detail.label}>
                  <small>{detail.label}</small>
                  <b>{detail.value}</b>
                </span>
              ))}
            </div>
            <div className="form-actions member-details-actions">
              <button type="button" className="btn primary" onClick={() => setViewing(null)}>Close</button>
            </div>
          </div>
        )}
      </Modal>
    </section>
  );
}

function RoomsPanelV2({
  refresh,
  admin = false,
}: {
  refresh: number;
  admin?: boolean;
}) {
  if (admin) return <AdminRoomsOverview refresh={refresh} />;
  return <RoomsPanelLegacy refresh={refresh} />;
}

function AdminRoomsOverview({ refresh }: { refresh: number }) {
  const rooms = useData<Row[]>("/rooms", refresh),
    members = useData<Row[]>("/delegation", refresh),
    teams = useData<Row[]>("/teams", refresh),
    finance = useData<{
      invoices?: Row[];
      payments?: Row[];
    }>("/finance", refresh),
    tournaments = useData<Row[]>("/tournaments", refresh),
    [teamFilter, setTeamFilter] = useState(""),
    [search, setSearch] = useState(""),
    [assignmentOpen, setAssignmentOpen] = useState(false),
    [assignmentMemberId, setAssignmentMemberId] = useState(""),
    [assignmentRoomId, setAssignmentRoomId] = useState(""),
    [assignmentBusy, setAssignmentBusy] = useState(false),
    [editing, setEditing] = useState<Row | null | undefined>(undefined),
    [roomBusy, setRoomBusy] = useState(false);

  const assignedMemberIds = useMemo(
    () =>
      new Set(
        rooms.data.flatMap((room) =>
          (room.assignments || []).map((assignment: Row) => String(assignment.member_id)),
        ),
      ),
    [rooms.data],
  );
  const unassignedMembers = members.data.filter(
    (member) => !assignedMemberIds.has(String(member.id)),
  );
  const memberRoom = useMemo(() => {
    const result = new Map<string, string>();
    rooms.data.forEach((room) =>
      (room.assignments || []).forEach((assignment: Row) =>
        result.set(String(assignment.member_id), String(room.id)),
      ),
    );
    return result;
  }, [rooms.data]);
  const activeTournament = tournaments.data.find(
    (tournament) => Number(tournament.active) === 1,
  );
  const singleRoomSupplement = Number(
    activeTournament?.single_room_supplement || 0,
  );
  const activeRoomInvoices = (finance.data?.invoices || []).filter(
    (invoice) =>
      invoice.status !== "cancelled" &&
      ["ROOM_ADJUSTMENT", "ROOM_CREDIT"].includes(invoice.invoice_type),
  );
  const adjustmentsByTeam = new Map<
    string,
    { invoiceTotal: number; creditTotal: number; count: number }
  >();
  activeRoomInvoices.forEach((invoice) => {
    const teamId = String(invoice.team_id || "");
    if (!teamId) return;
    const current = adjustmentsByTeam.get(teamId) || {
      invoiceTotal: 0,
      creditTotal: 0,
      count: 0,
    };
    if (invoice.invoice_type === "ROOM_CREDIT")
      current.creditTotal += Math.abs(Number(invoice.total_amount || 0));
    else current.invoiceTotal += Number(invoice.total_amount || 0);
    current.count += 1;
    adjustmentsByTeam.set(teamId, current);
  });
  const availablePlaces = rooms.data.reduce((total, room) => {
    if (Number(room.locked)) return total;
    const capacity = Math.max(0, Number(room.capacity || 0));
    const occupied = (room.assignments || []).length;
    return total + Math.max(0, capacity - occupied);
  }, 0);
  const query = search.trim().toLocaleLowerCase();
  const sortedTeams = [...teams.data].sort((a, b) =>
    String(a.name || "").localeCompare(String(b.name || "")),
  );
  const availableRoomOptions = rooms.data
    .filter((room) => {
      const selectedMember = members.data.find(
        (member) => String(member.id) === assignmentMemberId,
      );
      if (Number(room.locked)) return false;
      if (
        selectedMember &&
        room.team_id &&
        String(room.team_id) !== String(selectedMember.team_id)
      )
        return false;
      const assignments = room.assignments || [];
      const alreadyAssignedHere = assignments.some(
        (assignment: Row) =>
          String(assignment.member_id) === assignmentMemberId,
      );
      return assignments.length < Number(room.capacity || 0) || alreadyAssignedHere;
    })
    .sort((a, b) =>
      String(a.number || "").localeCompare(String(b.number || ""), undefined, {
        numeric: true,
        sensitivity: "base",
      }),
    );

  function openAssignment(memberId = "", roomId = "") {
    setAssignmentMemberId(memberId);
    setAssignmentRoomId(roomId);
    setAssignmentOpen(true);
  }

  async function saveAssignment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!assignmentMemberId || !assignmentRoomId) {
      toast.error("Choose a team member and a room");
      return;
    }
    const member = members.data.find(
      (item) => String(item.id) === assignmentMemberId,
    );
    const room = rooms.data.find(
      (item) => String(item.id) === assignmentRoomId,
    );
    setAssignmentBusy(true);
    try {
      await api("/rooms/assign", {
        method: "POST",
        body: JSON.stringify({
          roomId: assignmentRoomId,
          memberId: assignmentMemberId,
        }),
      });
      toast.success(`${member?.name || "Member"} assigned to Room ${room?.number || "pending"}`);
      setAssignmentOpen(false);
      setAssignmentMemberId("");
      setAssignmentRoomId("");
      await Promise.all([rooms.load(), finance.load()]);
    } catch (error: unknown) {
      toast.error(errorMessage(error));
    } finally {
      setAssignmentBusy(false);
    }
  }

  async function removeAssignment(memberId: string) {
    const member = members.data.find((item) => String(item.id) === memberId);
    try {
      await api("/rooms/assign", {
        method: "POST",
        body: JSON.stringify({ roomId: null, memberId }),
      });
      toast.success(`${member?.name || "Member"} removed from their room`);
      await Promise.all([rooms.load(), finance.load()]);
    } catch (error: unknown) {
      toast.error(errorMessage(error));
    }
  }

  async function saveRoom(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const body: any = Object.fromEntries(new FormData(event.currentTarget));
    body.capacity = Number(body.capacity || 2);
    body.price = Number(body.price || 0);
    body.locked = Number(body.locked || 0);
    if (body.team_id !== undefined) body.team_id = body.team_id || null;
    else if (!editing?.id) body.team_id = null;
    setRoomBusy(true);
    try {
      editing?.id
        ? await api(`/rooms/${editing.id}`, {
            method: "PUT",
            body: JSON.stringify(body),
          })
        : await api("/rooms", { method: "POST", body: JSON.stringify(body) });
      toast.success(editing?.id ? "Room updated" : "Room created");
      setEditing(undefined);
      await Promise.all([rooms.load(), finance.load()]);
    } catch (error: unknown) {
      toast.error(errorMessage(error));
    } finally {
      setRoomBusy(false);
    }
  }

  const roomMatches = (room: Row, teamNameValue: string) => {
    if (!query || teamNameValue.toLocaleLowerCase().includes(query)) return true;
    return (
      String(room.number || "").toLocaleLowerCase().includes(query) ||
      (room.assignments || []).some((assignment: Row) =>
        String(assignment.name || "").toLocaleLowerCase().includes(query),
      )
    );
  };
  const memberMatches = (member: Row, teamNameValue: string) =>
    !query ||
    teamNameValue.toLocaleLowerCase().includes(query) ||
    String(member.name || "").toLocaleLowerCase().includes(query);
  const teamGroups = sortedTeams
    .filter((team) => !teamFilter || teamFilter === String(team.id))
    .map((team) => {
      const teamLabel = String(team.name || "Team");
      const nameMatches = !query || teamLabel.toLocaleLowerCase().includes(query);
      const allTeamRooms = rooms.data
        .filter(
          (room) => String(room.team_id || "") === String(team.id),
        );
      const teamRooms = allTeamRooms
        .filter((room) => roomMatches(room, teamLabel))
        .sort((a, b) =>
          String(a.number || "").localeCompare(String(b.number || ""), undefined, {
            numeric: true,
            sensitivity: "base",
          }),
        );
      const teamUnassigned = unassignedMembers
        .filter((member) => String(member.team_id || "") === String(team.id))
        .filter((member) => memberMatches(member, teamLabel))
        .sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));
      const teamMembers = members.data.filter(
        (member) => String(member.team_id || "") === String(team.id),
      );
      const assignedCount = teamMembers.filter((member) =>
        assignedMemberIds.has(String(member.id)),
      ).length;
      return {
        team,
        teamLabel,
        totalRoomCount: allTeamRooms.length,
        teamRooms,
        teamUnassigned,
        memberCount: teamMembers.length,
        assignedCount,
        nameMatches,
      };
    })
    .filter(
      (group) =>
        !query || group.nameMatches || group.teamRooms.length > 0 || group.teamUnassigned.length > 0,
    );
  const unallocatedRooms = rooms.data
    .filter((room) => !room.team_id)
    .filter((room) => roomMatches(room, ""))
    .sort((a, b) =>
      String(a.number || "").localeCompare(String(b.number || ""), undefined, {
        numeric: true,
        sensitivity: "base",
      }),
    );
  const visibleUnassignedMembers =
    teamFilter === "__unallocated"
      ? []
      : unassignedMembers
          .filter(
            (member) => !teamFilter || String(member.team_id || "") === teamFilter,
          )
          .filter((member) => {
            const team = teams.data.find(
              (item) => String(item.id) === String(member.team_id),
            );
            return memberMatches(member, String(team?.name || ""));
          })
          .sort((a, b) => {
            const teamA = teamName(teams.data, a.team_id);
            const teamB = teamName(teams.data, b.team_id);
            return teamA.localeCompare(teamB) || String(a.name || "").localeCompare(String(b.name || ""));
          });
  const showUnallocatedRooms = !teamFilter || teamFilter === "__unallocated";
  const loading = rooms.loading || members.loading || teams.loading;
  const roomLabel = (room: Row, index?: number) =>
    room.number
      ? `Room ${room.number}`
      : `Room not numbered${index ? ` ${index}` : ""}`;
  const roomAdjustmentCount = activeRoomInvoices.length;

  return (
    <section className="admin-rooms-v2" aria-busy={loading}>
      <div className="admin-room-intro">
        <p>Room assignments, available places and accommodation price changes in one overview.</p>
        <div className="admin-room-deadline">
          <CalendarDays aria-hidden="true" />
          <span><b>Rooming deadline</b><small>1 April 2027</small></span>
        </div>
      </div>

      <div className="admin-room-toolbar">
        <label className="admin-room-filter">
          <span>Team</span>
          <select
            value={teamFilter}
            onChange={(event) => setTeamFilter(event.target.value)}
            aria-label="Filter rooms by team"
          >
            <option value="">All teams</option>
            <option value="__unallocated">Unallocated rooms</option>
            {sortedTeams.map((team) => (
              <option key={team.id} value={team.id}>{team.name}</option>
            ))}
          </select>
        </label>
        <label className="admin-room-search">
          <Search aria-hidden="true" />
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search a team, room or person"
            aria-label="Search a team, room or person"
          />
        </label>
        <button className="btn primary admin-room-add-button" onClick={() => setEditing(null)}>
          <Plus aria-hidden="true" /> Add room
        </button>
      </div>

      <div className="admin-room-stats">
        <article><span><Hotel aria-hidden="true" /></span><small>Rooms</small><b>{rooms.data.length}</b></article>
        <article><span><Users aria-hidden="true" /></span><small>Members with a room</small><b>{assignedMemberIds.size}/{members.data.length}</b></article>
        <article><span><Hotel aria-hidden="true" /></span><small>Places available</small><b>{availablePlaces}</b></article>
        <article className={unassignedMembers.length ? "needs-attention" : "is-ready"}><span><CircleAlert aria-hidden="true" /></span><small>Members without a room</small><b>{unassignedMembers.length}</b></article>
        <article><span><CircleDollarSign aria-hidden="true" /></span><small>Room invoices and credits</small><b>{roomAdjustmentCount}</b><em>{new Set(activeRoomInvoices.map((invoice) => String(invoice.team_id))).size} teams affected</em></article>
      </div>

      <section className={`admin-room-unassigned ${visibleUnassignedMembers.length ? "has-unassigned" : ""}`}>
        <div className="admin-room-section-heading">
          <div>
            <h2>Members without a room</h2>
            <p>{teamFilter === "__unallocated" ? "Choose a team to see members who need a room." : "Assign each delegation member to a room before 1 April 2027."}</p>
          </div>
          {visibleUnassignedMembers.length > 0 && <span className="admin-room-count">{visibleUnassignedMembers.length} to assign</span>}
        </div>
        {loading && !members.data.length ? (
          <p className="admin-room-empty">Loading room assignments…</p>
        ) : visibleUnassignedMembers.length ? (
          <div className="admin-room-unassigned-list">
            {visibleUnassignedMembers.map((member) => (
              <div className="admin-room-unassigned-person" key={member.id}>
                <span className="member-avatar">{String(member.name || "?").slice(0, 2).toUpperCase()}</span>
                <span className="admin-room-person-copy"><b>{member.name}</b><small>{teamName(teams.data, member.team_id)}</small></span>
                <button className="btn primary" onClick={() => openAssignment(String(member.id))}>Assign</button>
              </div>
            ))}
          </div>
        ) : (
          <p className="admin-room-empty">{teamFilter === "__unallocated" ? "Select a team to review its members." : "All visible team members have a room assignment."}</p>
        )}
      </section>

      <div className="admin-room-team-groups">
        {teamFilter !== "__unallocated" && teamGroups.map((group) => {
          const adjustment = adjustmentsByTeam.get(String(group.team.id));
          return (
            <section className="admin-room-team-group" key={group.team.id}>
              <div className="admin-room-team-heading">
                <div>
                  <h2>{group.teamLabel}</h2>
                  <p>{query && group.teamRooms.length !== group.totalRoomCount ? `${group.teamRooms.length} of ${group.totalRoomCount} rooms shown` : `${group.totalRoomCount} ${group.totalRoomCount === 1 ? "room" : "rooms"}`} · {group.assignedCount}/{group.memberCount} members assigned</p>
                </div>
                <div className="admin-room-team-actions">
                  {group.teamUnassigned.length > 0 && <span className="admin-room-count warning">{group.teamUnassigned.length} without a room</span>}
                  {(adjustment?.invoiceTotal || 0) > 0 && <span className="admin-room-finance-tag">Room invoice +{fmtMoney(adjustment?.invoiceTotal)}</span>}
                  {(adjustment?.creditTotal || 0) > 0 && <span className="admin-room-credit-tag">Room credit {fmtMoney(adjustment?.creditTotal)}</span>}
                  <button className="btn" onClick={() => setEditing({ team_id: group.team.id, capacity: 2, locked: 0 })}><Plus aria-hidden="true" /> Add room</button>
                </div>
              </div>
              {group.teamRooms.length ? (
                <div className="admin-room-cards">
                  {group.teamRooms.map((room, roomIndex) => {
                    const assignments = [...(room.assignments || [])].sort((a: Row, b: Row) =>
                      String(a.name || "").localeCompare(String(b.name || "")),
                    );
                    const occupied = assignments.length;
                    const capacity = Number(room.capacity || 0);
                    const isSingle = occupied === 1;
                    return (
                      <article className={`admin-room-card ${Number(room.locked) ? "is-locked" : ""}`} key={room.id}>
                        <div className="admin-room-card-heading">
                          <div className="admin-room-card-title"><Hotel aria-hidden="true" /><div><h3>{roomLabel(room, roomIndex + 1)}</h3><small>{occupied}/{capacity} places occupied</small></div></div>
                          <span className={`admin-room-status ${Number(room.locked) ? "locked" : occupied >= capacity ? "full" : "available"}`}>{Number(room.locked) ? "Locked" : occupied >= capacity ? "Full" : "Available"}</span>
                        </div>
                        <div className="admin-room-capacity" role="img" aria-label={`${occupied} of ${capacity} places occupied`}><span style={{ width: `${capacity ? Math.min(100, occupied / capacity * 100) : 0}%` }} /></div>
                        <div className="admin-room-price-line">
                          {isSingle ? <><b>Single occupancy</b><span>{singleRoomSupplement > 0 ? `Supplement ${fmtMoney(singleRoomSupplement)}` : "No single-room supplement"}</span></> : <><b>{occupied > 1 ? "Shared occupancy" : "No members assigned"}</b><span>{occupied === 0 ? `${capacity} places available` : `${Math.max(0, capacity - occupied)} places available`}</span></>}
                        </div>
                        <div className="admin-room-occupants">
                          {assignments.length ? assignments.map((assignment: Row) => (
                            <div className="admin-room-occupant" key={assignment.member_id}>
                              <span><b>{assignment.name}</b><small>{teamName(teams.data, assignment.team_id)}</small></span>
                              <button type="button" className="admin-room-move" onClick={() => openAssignment(String(assignment.member_id), String(room.id))}>Move</button>
                              <button type="button" className="room-remove" aria-label={`Remove ${assignment.name} from room`} title="Remove from room" onClick={() => void removeAssignment(String(assignment.member_id))}><Trash2 aria-hidden="true" /></button>
                            </div>
                          )) : <p className="admin-room-empty-occupants">No members assigned yet.</p>}
                        </div>
                        <div className="admin-room-card-actions">
                          {!Number(room.locked) && occupied < capacity && <button className="btn primary" onClick={() => openAssignment("", String(room.id))}>Assign member</button>}
                          <button className="btn" onClick={() => setEditing(room)}>Edit</button>
                          <Confirm
                            title="Delete room"
                            text={`Delete ${roomLabel(room)}? The room must be empty first.`}
                            onConfirm={async () => {
                              try {
                                await api(`/rooms/${room.id}`, { method: "DELETE" });
                                toast.success(`${roomLabel(room)} deleted`);
                                await Promise.all([rooms.load(), finance.load()]);
                              } catch (error: unknown) {
                                toast.error(errorMessage(error));
                              }
                            }}
                          >
                            <button className="danger-link" type="button">Delete</button>
                          </Confirm>
                        </div>
                      </article>
                    );
                  })}
                </div>
              ) : group.totalRoomCount > 0 ? (
                <p className="admin-room-empty">No rooms match your search.</p>
              ) : (
                <div className="admin-room-empty-team"><p>No rooms are allocated to this team yet.</p><button className="btn" onClick={() => setEditing({ team_id: group.team.id, capacity: 2, locked: 0 })}><Plus aria-hidden="true" /> Add the first room</button></div>
              )}
            </section>
          );
        })}
        {showUnallocatedRooms && (unallocatedRooms.length > 0 || teamFilter === "__unallocated") && (
          <section className="admin-room-team-group unallocated-room-group">
            <div className="admin-room-team-heading">
              <div><h2>Unallocated rooms</h2><p>These rooms are not assigned to a team yet.</p></div>
            </div>
            {unallocatedRooms.length ? (
              <div className="admin-room-cards">
                {unallocatedRooms.map((room, roomIndex) => {
                  const assignments = room.assignments || [];
                  const occupied = assignments.length;
                  const capacity = Number(room.capacity || 0);
                  return (
                    <article className={`admin-room-card ${Number(room.locked) ? "is-locked" : ""}`} key={room.id}>
                      <div className="admin-room-card-heading"><div className="admin-room-card-title"><Hotel aria-hidden="true" /><div><h3>{roomLabel(room, roomIndex + 1)}</h3><small>{occupied}/{capacity} places occupied</small></div></div><span className={`admin-room-status ${Number(room.locked) ? "locked" : occupied >= capacity ? "full" : "available"}`}>{Number(room.locked) ? "Locked" : occupied >= capacity ? "Full" : "Available"}</span></div>
                      <div className="admin-room-capacity" role="img" aria-label={`${occupied} of ${capacity} places occupied`}><span style={{ width: `${capacity ? Math.min(100, occupied / capacity * 100) : 0}%` }} /></div>
                      <div className="admin-room-price-line"><b>{occupied === 1 ? "Single occupancy" : occupied > 1 ? "Shared occupancy" : "No members assigned"}</b><span>{occupied === 1 && singleRoomSupplement > 0 ? `Supplement ${fmtMoney(singleRoomSupplement)}` : `${Math.max(0, capacity - occupied)} places available`}</span></div>
                      <div className="admin-room-occupants">{assignments.length ? assignments.map((assignment: Row) => <div className="admin-room-occupant" key={assignment.member_id}><span><b>{assignment.name}</b><small>{teamName(teams.data, assignment.team_id)}</small></span><button type="button" className="admin-room-move" onClick={() => openAssignment(String(assignment.member_id), String(room.id))}>Move</button><button type="button" className="room-remove" aria-label={`Remove ${assignment.name} from room`} onClick={() => void removeAssignment(String(assignment.member_id))}><Trash2 aria-hidden="true" /></button></div>) : <p className="admin-room-empty-occupants">No members assigned yet.</p>}</div>
                      <div className="admin-room-card-actions">{!Number(room.locked) && occupied < capacity && <button className="btn primary" onClick={() => openAssignment("", String(room.id))}>Assign member</button>}<button className="btn" onClick={() => setEditing(room)}>Edit</button><Confirm title="Delete room" text={`Delete ${roomLabel(room)}? The room must be empty first.`} onConfirm={async () => { try { await api(`/rooms/${room.id}`, { method: "DELETE" }); toast.success(`${roomLabel(room)} deleted`); await Promise.all([rooms.load(), finance.load()]); } catch (error: unknown) { toast.error(errorMessage(error)); } }}><button className="danger-link" type="button">Delete</button></Confirm></div>
                    </article>
                  );
                })}
              </div>
            ) : <p className="admin-room-empty">No unallocated rooms match this filter.</p>}
          </section>
        )}
        {!loading && teamGroups.length === 0 && unallocatedRooms.length === 0 && <p className="admin-room-empty">No rooms match your search.</p>}
      </div>

      <Modal title="Assign a team member to a room" description="Rooms are limited to their allocated team and available capacity." open={assignmentOpen} onOpenChange={(open) => !open && setAssignmentOpen(false)} className="admin-room-dialog">
        <form className="portal-form admin-room-assignment-form" onSubmit={saveAssignment}>
          <Field label="Team member" name="member_id" children={<select value={assignmentMemberId} required onChange={(event) => { setAssignmentMemberId(event.target.value); const selected = members.data.find((member) => String(member.id) === event.target.value); const room = rooms.data.find((item) => String(item.id) === assignmentRoomId); if (room && selected && room.team_id && String(room.team_id) !== String(selected.team_id)) setAssignmentRoomId(""); }}><option value="">Select a team member</option>{members.data.map((member) => <option key={member.id} value={member.id}>{member.name} · {teamName(teams.data, member.team_id)}{memberRoom.has(String(member.id)) ? ` · Room ${rooms.data.find((room) => String(room.id) === memberRoom.get(String(member.id)))?.number || "number pending"}` : " · No room"}</option>)}</select>} />
          <Field label="Room" name="room_id" children={<select value={assignmentRoomId} required onChange={(event) => setAssignmentRoomId(event.target.value)}><option value="">Select a room</option>{availableRoomOptions.map((room) => <option key={room.id} value={room.id}>{roomLabel(room)} · {room.team_id ? teamName(teams.data, room.team_id) : "will be allocated to the selected member's team"} · {(room.assignments || []).length}/{room.capacity}</option>)}</select>} />
          <div className="form-actions"><button type="button" className="btn" onClick={() => setAssignmentOpen(false)}>Cancel</button><button className="btn primary" disabled={assignmentBusy} aria-busy={assignmentBusy}>{assignmentBusy ? "Saving…" : "Save assignment"}</button></div>
        </form>
      </Modal>

      <Modal title={editing?.id ? `Edit ${roomLabel(editing)}` : "Add room"} open={editing !== undefined} onOpenChange={(open) => !open && setEditing(undefined)} className="admin-room-dialog">
        <form className="portal-form" onSubmit={saveRoom}>
          <Field label="Room number" name="number" defaultValue={editing?.number} required />
          <Field label="Capacity" name="capacity" type="number" defaultValue={editing?.capacity || 2} min={Math.max(1, (editing?.assignments || []).length)} required />
          <Field label="Allocated team" name="team_id" children={<select name="team_id" defaultValue={editing?.team_id || ""} disabled={Boolean(editing?.id && editing.assignments?.length)}><option value="">Not allocated</option>{sortedTeams.map((team) => <option key={team.id} value={team.id}>{team.name}</option>)}</select>} />
          {Boolean(editing?.id && editing.assignments?.length) && <p className="admin-room-edit-note">Move all assigned members before changing this room’s team.</p>}
          <Field label="Status" name="locked" children={<select name="locked" defaultValue={editing?.locked || 0}><option value="0">Available</option><option value="1">Locked</option></select>} />
          <FormButtons busy={roomBusy} onCancel={() => setEditing(undefined)} />
        </form>
      </Modal>
    </section>
  );
}

function RoomsPanelLegacy({ refresh }: { refresh: number }) {
  const admin = false;
  const rooms = useData("/rooms", refresh),
    members = useData("/delegation", refresh),
    teams = useData("/teams", refresh),
    [editing, setEditing] = useState<Row | null | undefined>(undefined),
    [memberId, setMemberId] = useState(""),
    [roomId, setRoomId] = useState(""),
    [teamFilter, setTeamFilter] = useState("");
  const assignedMemberIds = useMemo(
    () =>
      new Set(
        rooms.data.flatMap((room: Row) =>
          (room.assignments || []).map(
            (assignment: Row) => assignment.member_id,
          ),
        ),
      ),
    [rooms.data],
  );
  const unassignedMembers = members.data.filter(
    (member: Row) => !assignedMemberIds.has(member.id),
  );
  const visibleRooms = useMemo(
    () =>
      !teamFilter
        ? rooms.data
        : teamFilter === "__unassigned"
          ? rooms.data.filter((room: Row) => !room.team_id)
          : rooms.data.filter((room: Row) => String(room.team_id || "") === teamFilter),
    [rooms.data, teamFilter],
  );
  async function assign(
    rid: string | null = roomId || null,
    mid = memberId,
    previousRoomId: string | null = null,
    notify = true,
  ) {
    if (!mid) return toast.error("Choose a member");
    try {
      await api("/rooms/assign", {
        method: "POST",
        body: JSON.stringify({ roomId: rid, memberId: mid }),
      });
      const member = members.data.find((item: Row) => item.id === mid);
      await rooms.load();
      const room = rooms.data.find((item: Row) => item.id === rid);
      if (notify)
        toast.success(
          rid
            ? `${member?.name || "Member"} moved to Room ${room?.number || ""}`
            : `${member?.name || "Member"} removed from their room`,
          {
            action: {
              label: "Undo",
              onClick: () => assign(previousRoomId, mid, rid, false),
            },
          },
        );
      setMemberId("");
    } catch (e: unknown) {
      toast.error(errorMessage(e));
    }
  }
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const b: any = Object.fromEntries(new FormData(e.currentTarget));
    b.capacity = Number(b.capacity || 2);
    b.price = Number(b.price || 0);
    b.locked = Number(b.locked || 0);
    b.team_id = b.team_id || null;
    try {
      editing?.id
        ? await api(`/rooms/${editing.id}`, {
            method: "PUT",
            body: JSON.stringify(b),
          })
        : await api("/rooms", { method: "POST", body: JSON.stringify(b) });
      toast.success(editing?.id ? "Room updated" : "Room created");
      setEditing(undefined);
      rooms.load();
    } catch (err: unknown) {
      toast.error(errorMessage(err));
    }
  }
  return (
    <>
      <section className="panel room-assign">
        <div>
          <h3>Room allocation</h3>
          <p>
            All rooms use the centrally configured price. A supplement applies
            automatically when a room has only one assigned person.
          </p>
        </div>
        {admin && (
          <button className="btn primary" onClick={() => setEditing(null)}>
            <Plus /> Add room
          </button>
        )}
        <select value={memberId} onChange={(e) => setMemberId(e.target.value)}>
          <option value="">Choose member</option>
          {members.data.map((m: Row) => (
            <option key={m.id} value={m.id}>
              {m.name}
              {admin ? ` · ${teamName(teams.data, m.team_id)}` : ""}
            </option>
          ))}
        </select>
        <select value={roomId} onChange={(e) => setRoomId(e.target.value)}>
          <option value="">Unassigned / No room</option>
          {visibleRooms.map((r: Row) => (
            <option key={r.id} value={r.id}>
              Room {r.number}
            </option>
          ))}
        </select>
        {roomId && (
          <button className="btn primary" onClick={() => assign()}>
            <Hotel /> Assign / move
          </button>
        )}
      </section>
      <div className="room-workspace">
        <section className="panel room-members">
          <h3>Unassigned members</h3>
          <div
            className="room-unassigned-drop"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              const mid = e.dataTransfer.getData("memberId"),
                previous = e.dataTransfer.getData("roomId") || null;
              void assign(null, mid, previous);
            }}
          >
            <small>Drop a person here to remove their room assignment</small>
          </div>
          {unassignedMembers.map((m: Row) => (
            <div
              draggable
              key={m.id}
              onDragStart={(e) => {
                e.dataTransfer.setData("memberId", m.id);
                e.dataTransfer.setData("roomId", "");
              }}
            >
              <span className="member-avatar">
                {m.name.slice(0, 2).toUpperCase()}
              </span>
              <span>
                {m.name}
                <small>
                  {admin ? teamName(teams.data, m.team_id) : m.role}
                </small>
              </span>
            </div>
          ))}
        </section>
        <div className="room-list-column">
          {admin && (
            <div className="room-team-filter">
              <label htmlFor="room-team-filter">Filter rooms by team</label>
              <select
                id="room-team-filter"
                value={teamFilter}
                onChange={(event) => {
                  setTeamFilter(event.target.value);
                  setRoomId("");
                }}
              >
                <option value="">All teams</option>
                <option value="__unassigned">Unallocated rooms</option>
                {teams.data.map((team: Row) => (
                  <option key={team.id} value={team.id}>{team.name}</option>
                ))}
              </select>
            </div>
          )}
          <div className="roomgrid">
            {visibleRooms.length ? visibleRooms.map((r: Row) => (
            <article
              key={r.id}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) =>
                assign(
                  r.id,
                  e.dataTransfer.getData("memberId"),
                  e.dataTransfer.getData("roomId") || null,
                )
              }
            >
              <div>
                <Hotel />
                <b>Room {r.number}</b>
                <small>
                  {r.assignments?.length || 0} / {r.capacity}
                </small>
              </div>
              <p className="room-team">
                {r.team_id
                  ? teamName(teams.data, r.team_id)
                  : "Available to allocate"}{" "}
                ·{" "}
                {r.assignments?.length === 1
                  ? "Single occupancy"
                  : "Shared occupancy"}
              </p>
              {r.assignments?.map((a: Row) => (
                <span
                  className="room-assignment"
                  key={a.member_id}
                  draggable
                  onDragStart={(e) => {
                    e.stopPropagation();
                    e.dataTransfer.setData("memberId", a.member_id);
                    e.dataTransfer.setData("roomId", r.id);
                  }}
                >
                  <b>{a.name}</b>
                  <button
                    type="button"
                    className="room-remove"
                    data-room-remove="true"
                    aria-label={`Remove ${a.name} from room`}
                    title="Remove from room"
                    onClick={(e) => {
                      e.stopPropagation();
                      void assign(null, a.member_id, r.id);
                    }}
                  >
                    <Trash2 aria-hidden="true" />
                  </button>
                </span>
              ))}
              {(r.assignments?.length || 0) < r.capacity && (
                <em>{r.locked ? "Locked" : "Drop a member here"}</em>
              )}
              {admin && (
                <div className="room-actions">
                  <button className="text-action" onClick={() => setEditing(r)}>
                    Edit room
                  </button>
                  <Confirm
                    title="Delete room"
                    text={`Delete Room ${r.number}? The room must be empty first.`}
                    onConfirm={async () => {
                      try {
                        await api(`/rooms/${r.id}`, { method: "DELETE" });
                        toast.success(`Room ${r.number} deleted`);
                        rooms.load();
                      } catch (error: unknown) {
                        toast.error(errorMessage(error));
                      }
                    }}
                  >
                    <button className="danger-link" type="button">
                      Delete room
                    </button>
                  </Confirm>
                </div>
              )}
            </article>
            )) : <p className="room-filter-empty">No rooms match this filter.</p>}
          </div>
        </div>
      </div>
      {admin && (
        <Modal
          title={editing?.id ? `Edit room ${editing.number}` : "Add room"}
          open={editing !== undefined}
          onOpenChange={(v) => !v && setEditing(undefined)}
        >
          <form className="portal-form" onSubmit={save}>
            <Field
              label="Room number"
              name="number"
              defaultValue={editing?.number}
              required
            />
            <Field
              label="Capacity"
              name="capacity"
              type="number"
              defaultValue={editing?.capacity || 2}
              required
            />
            <Field
              label="Allocated team"
              name="team_id"
              children={
                <select name="team_id" defaultValue={editing?.team_id || ""}>
                  <option value="">Not allocated</option>
                  {teams.data.map((t: Row) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              }
            />
            <Field
              label="Status"
              name="locked"
              children={
                <select name="locked" defaultValue={editing?.locked || 0}>
                  <option value="0">Available</option>
                  <option value="1">Locked</option>
                </select>
              }
            />
            <FormButtons busy={false} onCancel={() => setEditing(undefined)} />
          </form>
        </Modal>
      )}
    </>
  );
}

function SponsorPanel({ refresh }: { refresh: number }) {
  const links = useData("/links", refresh),
    sponsors = links.data
      .filter((l: Row) => l.category === "Sponsor")
      .sort((a: Row, b: Row) => Number(a.sort_order) - Number(b.sort_order)),
    [editing, setEditing] = useState<Row | null | undefined>(undefined),
    [busy, setBusy] = useState(false);
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    const b: any = Object.fromEntries(new FormData(e.currentTarget)),
      file = b.logo_file;
    try {
      if (file instanceof File && file.size) {
        const uploaded = await uploadFile(file, { maxSide: 1200, optimizeSmall: true });
        b.url = uploaded.url;
      } else if (editing?.url) b.url = editing.url;
      else throw new Error("Choose a sponsor logo");
      const darkFile = b.dark_logo_file;
      if (darkFile instanceof File && darkFile.size) {
        const uploadedDark = await uploadFile(darkFile, { maxSide: 1200, optimizeSmall: true });
        b.dark_url = uploadedDark.url;
      } else if (editing?.dark_url) b.dark_url = editing.dark_url;
      delete b.logo_file;
      delete b.dark_logo_file;
      b.category = "Sponsor";
      b.sort_order = Number(b.sort_order || 0);
      b.active = Number(b.active ?? 1);
      editing?.id
        ? await api(`/links/${editing.id}`, {
            method: "PUT",
            body: JSON.stringify(b),
          })
        : await api("/links", { method: "POST", body: JSON.stringify(b) });
      toast.success("Sponsor saved");
      setEditing(undefined);
      links.load();
    } catch (err: unknown) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  async function move(item: Row, direction: number) {
    const index = sponsors.findIndex((x: Row) => x.id === item.id),
      other = sponsors[index + direction];
    if (!other) return;
    await Promise.all([
      api(`/links/${item.id}`, {
        method: "PUT",
        body: JSON.stringify({ sort_order: other.sort_order }),
      }),
      api(`/links/${other.id}`, {
        method: "PUT",
        body: JSON.stringify({ sort_order: item.sort_order }),
      }),
    ]);
    links.load();
  }
  return (
    <section className="panel">
      <div className="panelhead">
        <div>
          <h3>Sponsor banner</h3>
          <small>Upload logos, set destinations and control their order</small>
        </div>
        <button className="btn primary" onClick={() => setEditing(null)}>
          <Plus /> Add sponsor
        </button>
      </div>
      <div className="sponsor-admin-grid">
        {sponsors.map((s: Row, i: number) => (
          <article
            className={
              "sponsor-admin-card" + (s.dark_url ? " has-dark-logo" : "")
            }
            key={s.id}
          >
            <div className="sponsor-admin-preview">
              <img
                className="sponsor-admin-logo-light"
                src={s.url}
                alt={sponsorAlt(s.title, s.url)}
              />
              {s.dark_url && (
                <img
                  className="sponsor-admin-logo-dark"
                  src={s.dark_url}
                  alt=""
                />
              )}
            </div>
            <div>
              <b>{s.title}</b>
              <small>{s.active ? "Visible" : "Hidden"}</small>
            </div>
            <div className="row-actions">
              <button disabled={i === 0} onClick={() => move(s, -1)}>
                ←
              </button>
              <button
                disabled={i === sponsors.length - 1}
                onClick={() => move(s, 1)}
              >
                →
              </button>
              <button onClick={() => setEditing(s)}>Edit</button>
              <Confirm
                title="Delete sponsor"
                text={`Remove ${s.title} from the banner?`}
                onConfirm={async () => {
                  await api(`/links/${s.id}`, { method: "DELETE" });
                  links.load();
                }}
              >
                <button className="danger-link">Delete</button>
              </Confirm>
            </div>
          </article>
        ))}
      </div>
      <Modal
        title={editing?.id ? "Edit sponsor" : "Add sponsor"}
        open={editing !== undefined}
        onOpenChange={(v) => !v && setEditing(undefined)}
      >
        <form className="portal-form" onSubmit={save}>
          <Field
            label="Sponsor name"
            name="title"
            defaultValue={editing?.title}
            required
          />
          <Field
            label="Logo file"
            name="logo_file"
            type="file"
            required={!editing?.id}
          />
          <Field
            label="White/dark-mode logo (optional)"
            name="dark_logo_file"
            type="file"
          />
          <Field
            label="Clickable destination"
            name="target_url"
            type="url"
            defaultValue={editing?.target_url}
          />
          <Field
            label="Display order"
            name="sort_order"
            type="number"
            defaultValue={editing?.sort_order ?? sponsors.length}
          />
          <Field
            label="Visibility"
            name="active"
            children={
              <select name="active" defaultValue={editing?.active ?? 1}>
                <option value="1">Visible</option>
                <option value="0">Hidden</option>
              </select>
            }
          />
          <Field
            label="Description"
            name="description"
            defaultValue={editing?.description}
          />
          <FormButtons busy={busy} onCancel={() => setEditing(undefined)} />
        </form>
      </Modal>
    </section>
  );
}

function Invites({ refresh }: { refresh: number }) {
  const invites = useData("/invites", refresh),
    teams = useData("/teams", refresh),
    registrations = useData("/preregistrations", refresh),
    [open, setOpen] = useState(false);
  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const b = Object.fromEntries(new FormData(e.currentTarget));
    try {
      const out = await api("/invites", {
        method: "POST",
        body: JSON.stringify(b),
      });
      toast.success(
        out.emailSent
          ? `Invite ${out.code} created and emailed`
          : `Invite ${out.code} created${b.recipient_email ? "; email delivery is not configured" : ""}`,
      );
      setOpen(false);
      invites.load();
    } catch (e: unknown) {
      toast.error(errorMessage(e));
    }
  }
  return (
    <>
      <section className="panel">
        <div className="panelhead">
          <div>
            <h3>Selected teams without a portal code</h3>
            <small>
              This list is for older selections made before the portal code was
              included with the selection confirmation.
            </small>
          </div>
        </div>
        {registrations.data
          .filter(
            (r: Row) =>
              (r.selected || r.selection_email_sent_at) &&
              !r.portal_invitation_sent_at,
          )
          .map((r: Row) => (
            <div className="portal-row invite-row" key={r.id}>
              <span>
                <b>{r.club_name}</b>
                <small>{r.email}</small>
              </span>
              <Badge>Portal code missing</Badge>
            </div>
          ))}
        {!registrations.data.some(
          (r: Row) =>
            (r.selected || r.selection_email_sent_at) &&
            !r.portal_invitation_sent_at,
        ) && <Empty text="No selected teams are missing a portal code" />}
      </section>
      <section className="panel">
        <div className="panelhead">
          <h3>Team invites</h3>
          <button className="btn primary" onClick={() => setOpen(true)}>
            <Plus /> Create invite
          </button>
        </div>
        <div className="portal-table">
          {invites.data.map((i) => (
            <div className="portal-row invite-row" key={i.id}>
              <code>{i.code}</code>
              <span>
                <b>{teamName(teams.data, i.team_id)}</b>
                <small>{i.recipient_email || "Link only"}</small>
              </span>
              <Badge>{i.used ? "Used" : "Unused"}</Badge>
              <span>{i.used ? "—" : "Never expires"}</span>
              <div className="row-actions">
                <button
                  onClick={async () => {
                    await api(`/invites/${i.id}/resend`, { method: "POST" });
                    toast.success("Invite resend recorded");
                  }}
                >
                  Resend
                </button>
                <Confirm
                  title="Delete invite"
                  text="Delete this invite code?"
                  onConfirm={async () => {
                    await api(`/invites/${i.id}`, { method: "DELETE" });
                    invites.load();
                  }}
                >
                  <button className="danger-link">Delete</button>
                </Confirm>
              </div>
            </div>
          ))}
        </div>
        <Modal title="Create team invite" open={open} onOpenChange={setOpen}>
          <form className="portal-form" onSubmit={create}>
            <Field
              label="Team"
              name="team_id"
              children={
                <select name="team_id" required>
                  <option value="">Choose team</option>
                  {teams.data.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              }
            />
            <Field
              label="Recipient email (optional)"
              name="recipient_email"
              type="email"
            />
            <FormButtons busy={false} onCancel={() => setOpen(false)} />
          </form>
        </Modal>
      </section>
    </>
  );
}

function Finance({
  refresh,
  admin = false,
}: {
  refresh: number;
  admin?: boolean;
}) {
  const finance = useData<{
      settings?: Row;
      invoices?: Row[];
      payments?: Row[];
      costs?: Row[];
      team_summaries?: Row[];
      review_flags?: Row[];
    }>("/finance", refresh),
    teams = useData("/teams", refresh),
    approval = useData<Row | Row[]>(
      admin ? "/team-reviews" : "/team-review",
      refresh,
    ),
    [tab, setTab] = useState("overview"),
    [editing, setEditing] = useState<Row | null>(null),
    invoices = finance.data?.invoices || [],
    payments = finance.data?.payments || [],
    costs = finance.data?.costs || [],
    teamReview = !admin && !Array.isArray(approval.data) ? approval.data : {},
    teamApprovalStatus =
      teamReview.team?.review_status ||
      teamReview.review_status ||
      "information_incomplete";
  const legacyUnpaid = costs.filter((cost: Row) => cost.status !== "paid"),
    legacyOutstanding = legacyUnpaid.reduce(
      (sum: number, cost: Row) => sum + Number(cost.amount || 0),
      0,
    ),
    paid = payments.reduce(
      (sum, payment) => sum + Number(payment.amount || 0),
      0,
    ),
    invoiced = invoices.reduce(
      (sum, invoice) => sum + Number(invoice.total_amount || 0),
      0,
    );
  async function issue(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    try {
      await api("/finance/issue", {
        method: "POST",
        body: JSON.stringify(Object.fromEntries(new FormData(e.currentTarget))),
      });
      toast.success("Invoice issued");
      finance.load();
      setEditing(null);
    } catch (error: unknown) {
      toast.error(errorMessage(error));
    }
  }
  async function record(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    try {
      const body: any = Object.fromEntries(new FormData(e.currentTarget));
      body.method = "BANK_TRANSFER";
      body.reference =
        body.reference ||
        invoices.find((invoice: Row) => invoice.id === editing?.invoice_id)
          ?.invoice_number ||
        "";
      body.idempotency_key = crypto.randomUUID();
      setEditing(null);
      await api("/finance/record-payment", {
        method: "POST",
        body: JSON.stringify(body),
      });
      toast.success("Payment recorded");
      finance.load();
    } catch (error: unknown) {
      toast.error(errorMessage(error));
    }
  }
  useEffect(() => {
    if (editing?.form !== "payment") return;
    const reference =
      invoices.find((invoice: Row) => invoice.id === editing.invoice_id)
        ?.invoice_number || "";
    if (!reference) return;
    requestAnimationFrame(() => {
      const input = document.querySelector<HTMLInputElement>(
        'input[name="reference"]',
      );
      if (input) {
        input.value = reference;
        input.defaultValue = reference;
      }
    });
  }, [editing]);
  async function saveSettings(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    try {
      await api("/finance/settings", {
        method: "POST",
        body: JSON.stringify(Object.fromEntries(new FormData(e.currentTarget))),
      });
      toast.success("Finance settings saved");
      finance.load();
    } catch (error: unknown) {
      toast.error(errorMessage(error));
    }
  }
  async function removeInvoice(invoice: Row) {
    const hasPayments = payments.some(
      (payment) => payment.invoice_id === invoice.id,
    );
    try {
      const result = await api(`/finance/invoices/${invoice.id}`, {
        method: "DELETE",
      });
      toast.success(
        result.cancelled || hasPayments
          ? "Invoice cancelled because it has payments"
          : "Invoice deleted",
      );
      finance.load();
    } catch (error: unknown) {
      toast.error(errorMessage(error));
    }
  }
  if (!admin)
    return (
      <TeamPaymentsSimple finance={finance.data || {}} approval={teamReview} />
    );
  return (
    <>
      <div className="finance-tabs">
        <button
          className={tab === "overview" ? "active" : ""}
          onClick={() => setTab("overview")}
        >
          Overview
        </button>
        <button
          className={tab === "invoices" ? "active" : ""}
          onClick={() => setTab("invoices")}
        >
          Invoices
        </button>
        <button
          className={tab === "payments" ? "active" : ""}
          onClick={() => setTab("payments")}
        >
          Payments
        </button>
        <button
          className={tab === "settings" ? "active" : ""}
          onClick={() => setTab("settings")}
        >
          Settings
        </button>
      </div>
      {tab === "overview" && (
        <>
          <div className="cards cost">
            <article>
              <small>Invoice total</small>
              <b>{fmtMoney(invoiced)}</b>
            </article>
            <article>
              <small>Invoice payments received</small>
              <b>{fmtMoney(paid)}</b>
            </article>
            <article>
              <small>Invoice balance</small>
              <b>{fmtMoney(Math.max(0, invoiced - paid))}</b>
            </article>
            <article>
              <small>Unpaid costs</small>
              <b>{fmtMoney(legacyOutstanding)}</b>
            </article>
          </div>
          <section className="panel">
            <div className="panelhead">
              <div>
                <h3>Unpaid costs</h3>
                <small>
                  Existing accommodation and other cost records. These are shown
                  separately from issued invoices.
                </small>
              </div>
            </div>
            <div className="portal-table">
              {legacyUnpaid.map((cost: Row) => (
                <div className="portal-row payment-row" key={cost.id}>
                  <span>
                    <b>
                      {cost.team_name || teamName(teams.data, cost.team_id)}
                    </b>
                    <small>{cost.description}</small>
                  </span>
                  <b>{fmtMoney(cost.amount)}</b>
                  <Badge>{cost.status}</Badge>
                  <span>{fmtDate(cost.due_date)}</span>
                </div>
              ))}
              {!legacyUnpaid.length && <Empty text="No unpaid costs" />}
            </div>
          </section>
          <section className="panel">
            <div className="panelhead">
              <div>
                <h3>Invoice progress by team</h3>
                <small>
                  Only issued invoices and finance payment records are included
                  here.
                </small>
              </div>
            </div>
            <div className="finance-team-grid">
              {teams.data.map((team: Row) => {
                const rows = invoices.filter(
                    (invoice) => invoice.team_id === team.id,
                  ),
                  total = rows.reduce(
                    (sum, invoice) => sum + Number(invoice.total_amount || 0),
                    0,
                  ),
                  received = payments
                    .filter((payment) => payment.team_id === team.id)
                    .reduce(
                      (sum, payment) => sum + Number(payment.amount || 0),
                      0,
                    );
                return (
                  <article key={team.id}>
                    <TeamMark team={team} />
                    <span>
                      <b>{team.name}</b>
                      <small>
                        {fmtMoney(received)} of {fmtMoney(total)} received
                      </small>
                    </span>
                    <strong>
                      {total ? `${Math.round((received / total) * 100)}%` : "—"}
                    </strong>
                  </article>
                );
              })}
            </div>
          </section>
        </>
      )}
      {!admin && (
        <section className="panel payment-approval">
          <div className="panelhead">
            <div>
              <span className="eyebrow">Approved financial snapshot</span>
              <h3>Payment</h3>
              <small>
                Your payment amount is based on the information approved by both
                your team and PCF BATTLE.
              </small>
            </div>
            <Badge>
              {teamApprovalStatus === "approved_payment_open"
                ? "Payment available"
                : teamApprovalStatus || "Information incomplete"}
            </Badge>
          </div>
          {teamApprovalStatus === "approved_payment_open" ? (
            <>
              <div className="payment-summary-grid">
                <article>
                  <small>Payable delegation</small>
                  <b>{teamReview.members?.length || 0} people</b>
                  <span>
                    {fmtMoney(teamReview.pricing?.unitPrice || 0)} per person
                  </span>
                </article>
                <article>
                  <small>Participation fee</small>
                  <b>
                    {fmtMoney(teamReview.pricing?.participantSubtotal || 0)}
                  </b>
                  <span>Based on approved delegation</span>
                </article>
                <article>
                  <small>Single-room supplements</small>
                  <b>
                    {fmtMoney(teamReview.pricing?.accommodationSupplement || 0)}
                  </b>
                  <span>
                    {teamReview.pricing?.singleRoomCount || 0} single room(s)
                  </span>
                </article>
                <article className="payment-total">
                  <small>Approved total</small>
                  <b>{fmtMoney(teamReview.pricing?.total || 0)}</b>
                  <span>Final approved amount</span>
                </article>
              </div>
              <div className="payment-schedule">
                <div>
                  <span>
                    Fixed deposit
                  </span>
                  <b>{fmtMoney(teamReview.pricing?.deposit || 0)}</b>
                </div>
                <div>
                  <span>
                    Remaining balance after confirmed deposit payment
                  </span>
                  <b>{fmtMoney(teamReview.pricing?.balance || 0)}</b>
                </div>
              </div>
              <div className="payment-next-step">
                <b>Payment options</b>
                <span>
                  {invoices.length
                    ? "Your invoice is available below. Online payment will appear when the payment provider is connected."
                    : "Your fixed deposit invoice is issued when Team Confirmation is approved. The final payment request is based on the approved Final Delegation List."}
                </span>
              </div>
            </>
          ) : (
            <div className="payment-locked">
              <b>Payment is not available yet</b>
              <span>
                Complete <strong>Review & confirm</strong>. Payment opens only
                after Admin has reviewed and approved the confirmed information.
              </span>
            </div>
          )}
        </section>
      )}
      {tab === "invoices" && (
        <section className="panel">
          <div className="panelhead">
            <h3>Invoices</h3>
            {admin && (
              <button
                className="btn primary"
                onClick={() => setEditing({ form: "invoice" })}
              >
                Issue invoice
              </button>
            )}
          </div>
          <div className="portal-table">
            {invoices.map((invoice) => {
              const hasPayments = payments.some(
                (payment) => payment.invoice_id === invoice.id,
              );
              return (
                <div className="portal-row payment-row" key={invoice.id}>
                  <span>
                    <b>{invoice.invoice_number}</b>
                    <small>
                      {invoice.team_name} · {invoice.participant_count} people
                    </small>
                  </span>
                  <b>{fmtMoney(invoice.total_amount)}</b>
                  <Badge>{invoice.status}</Badge>
                  <span>{fmtDate(invoice.due_at)}</span>
                  {admin && (
                    <>
                      <button
                        onClick={() =>
                          setEditing({
                            form: "payment",
                            invoice_id: invoice.id,
                          })
                        }
                      >
                        Record payment
                      </button>
                      {invoice.status !== "cancelled" && (
                        <Confirm
                          title={
                            hasPayments ? "Cancel invoice" : "Delete invoice"
                          }
                          text={
                            hasPayments
                              ? "This invoice has payments and will be cancelled to preserve its financial history."
                              : "Delete this unpaid invoice? This cannot be undone."
                          }
                          onConfirm={() => removeInvoice(invoice)}
                        >
                          <button className="danger-link" type="button">
                            {hasPayments ? "Cancel invoice" : "Delete"}
                          </button>
                        </Confirm>
                      )}
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}
      {tab === "payments" && (
        <section className="panel">
          <div className="panelhead">
            <h3>Payment history</h3>
          </div>
          <div className="portal-table">
            {payments.map((payment) => (
              <div className="portal-row payment-row" key={payment.id}>
                <span>
                  <b>{payment.invoice_number}</b>
                  <small>
                    {payment.method} · {payment.reference || "No reference"}
                  </small>
                </span>
                <b>{fmtMoney(payment.amount)}</b>
                <span>{fmtDate(payment.received_at)}</span>
              </div>
            ))}
          </div>
        </section>
      )}
      {tab === "settings" && (
        <section className="panel">
          <div className="panelhead">
            <div>
              <h3>Finance settings</h3>
              <small>These values are used for future invoices.</small>
            </div>
          </div>
          <form className="portal-form" onSubmit={saveSettings}>
            <Field
              label="Price per person"
              name="price_per_person"
              type="number"
              defaultValue={finance.data?.settings?.price_per_person || 325}
              required
            />
            <Field
              label="Deposit percentage"
              name="deposit_percentage"
              type="number"
              defaultValue={finance.data?.settings?.deposit_percentage || 30}
              required
            />
            <Field
              label="Legal organization name"
              name="legal_name"
              defaultValue={finance.data?.settings?.legal_name || ""}
            />
            <Field
              label="IBAN"
              name="iban"
              defaultValue={finance.data?.settings?.iban || ""}
            />
            <Field
              label="BIC"
              name="bic"
              defaultValue={finance.data?.settings?.bic || ""}
            />
            <Field
              label="Bank name"
              name="bank_name"
              defaultValue={finance.data?.settings?.bank_name || ""}
            />
            <FormButtons busy={false} onCancel={() => undefined} />
          </form>
        </section>
      )}
      {admin && editing?.form === "invoice" && (
        <Modal title="Issue invoice" open onOpenChange={() => setEditing(null)}>
          <form className="portal-form" onSubmit={issue}>
            <Field
              label="Team"
              name="team_id"
              children={
                <select name="team_id" required>
                  <option value="">Choose team</option>
                  {teams.data.map((team: Row) => (
                    <option key={team.id} value={team.id}>
                      {team.name}
                    </option>
                  ))}
                </select>
              }
            />
            <p className="form-help wide">
              The delegation count, base price and single-room supplements are
              calculated automatically from the team&apos;s approved review
              snapshot.
            </p>
            <Field label="Due date" name="due_at" type="date" />
            <FormButtons busy={false} onCancel={() => setEditing(null)} />
          </form>
        </Modal>
      )}
      {admin && editing?.form === "payment" && (
        <Modal
          title="Record payment"
          open
          onOpenChange={() => setEditing(null)}
        >
          <form className="portal-form" onSubmit={record}>
            <input type="hidden" name="invoice_id" value={editing.invoice_id} />
            <Field label="Amount" name="amount" type="number" required />
            <Field
              label="Method"
              name="method"
              children={
                <select name="method">
                  <option value="BANK_TRANSFER">Bank transfer</option>
                </select>
              }
            />
            <Field label="Payment reference" name="reference" />
            <Field
              label="Date received"
              name="received_at"
              type="date"
              defaultValue={new Date().toISOString().slice(0, 10)}
              required
            />
            <Field label="Internal note" name="note" />
            <FormButtons busy={false} onCancel={() => setEditing(null)} />
          </form>
        </Modal>
      )}
    </>
  );
}

function AdminFinanceSimple({ refresh }: { refresh: number }) {
  const finance = useData<{
      settings?: Row;
      invoices?: Row[];
      payments?: Row[];
      costs?: Row[];
      team_summaries?: Row[];
      review_flags?: Row[];
    }>("/finance", refresh),
    teams = useData<Row[]>("/teams", refresh),
    reviews = useData<Row[]>("/team-reviews", refresh),
    [editing, setEditing] = useState<Row | null>(null),
    [tab, setTab] = useState<"accounts" | "invoices" | "payments" | "settings">("accounts"),
    [accountSearch, setAccountSearch] = useState(""),
    [accountFilter, setAccountFilter] = useState<"all" | "needs_review" | "overdue" | "due_soon" | "outstanding">("all"),
    [invoiceSearch, setInvoiceSearch] = useState(""),
    [invoiceFilter, setInvoiceFilter] = useState<"all" | "outstanding" | "overdue" | "paid">("all"),
    [invoiceTeamFilter, setInvoiceTeamFilter] = useState("all"),
    [invoiceTypeFilter, setInvoiceTypeFilter] = useState("all"),
    [invoiceDateFrom, setInvoiceDateFrom] = useState(""),
    [invoiceDateTo, setInvoiceDateTo] = useState(""),
    [paymentSearch, setPaymentSearch] = useState(""),
    [paymentTeamFilter, setPaymentTeamFilter] = useState("all"),
    [paymentMethodFilter, setPaymentMethodFilter] = useState("all"),
    [paymentDateFrom, setPaymentDateFrom] = useState(""),
    [paymentDateTo, setPaymentDateTo] = useState(""),
    [busyTeam, setBusyTeam] = useState<string | null>(null),
    [resolvingFlag, setResolvingFlag] = useState<string | null>(null);

  const invoices = getInvoiceBalances(finance.data).filter(
      (invoice: Row) => invoice.status !== "cancelled",
    ),
    payments = finance.data?.payments || [],
    reviewFlags = finance.data?.review_flags || [],
    todayKey = brusselsDateKey(new Date()),
    dueSoonDate = new Date(new Date(todayKey + "T00:00:00Z").getTime() + 60 * 86400000),
    dueSoonKey = dueSoonDate.toISOString().slice(0, 10),
    waiting = reviews.data.filter(
      (team: Row) => team.review_status === "awaiting_admin",
    ).length;

  const accountRows = reviews.data.map((review: Row) => {
    const team =
        teams.data.find((item: Row) => item.id === review.id) || review,
      workflow = (finance.data?.team_summaries || []).find((item: Row) => String(item.team_id) === String(review.id)) || {},
      teamInvoices = invoices.filter(
        (invoice: Row) => invoice.team_id === review.id,
      ),
      deposit = teamInvoices.find(
        (invoice: Row) => invoice.invoice_type === "DEPOSIT",
      ),
      balance = teamInvoices.find(
        (invoice: Row) => invoice.invoice_type === "BALANCE",
      ),
      adjustments = teamInvoices.filter((invoice: Row) =>
        ["ROOM_ADJUSTMENT", "ROOM_CREDIT"].includes(invoice.invoice_type),
      ),
      teamPaid = Number(workflow.total_paid ?? payments
        .filter((payment: Row) =>
          teamInvoices.some((invoice: Row) => invoice.id === payment.invoice_id),
        )
        .reduce(
          (sum: number, payment: Row) => sum + Number(payment.amount || 0),
          0,
        )),
      netInvoiceTotal = teamInvoices.reduce(
        (sum: number, invoice: Row) =>
          sum + Number(invoice.total_amount || 0),
        0,
      ),
      accountOutstanding = Number(workflow.total_outstanding ?? Math.max(0, netInvoiceTotal - teamPaid)),
      overdueInvoices = teamInvoices.filter((invoice: Row) =>
        isInvoiceOverdue(invoice),
      ),
      dueSoonInvoices = teamInvoices.filter((invoice: Row) => {
        const dueDate = String(invoice.due_at || "").slice(0, 10);
        return dueDate >= todayKey && dueDate <= dueSoonKey && invoice.remaining > 0.009;
      }),
      rawOverdue = overdueInvoices.reduce(
        (sum: number, invoice: Row) => sum + Number(invoice.remaining || 0),
        0,
      ),
      effectiveOverdue = Math.min(accountOutstanding, rawOverdue),
      rawDueSoon = dueSoonInvoices.reduce(
        (sum: number, invoice: Row) => sum + Number(invoice.remaining || 0),
        0,
      ),
      effectiveDueSoon = Math.min(
        Math.max(0, accountOutstanding - effectiveOverdue),
        rawDueSoon,
      ),
      overdueCount = effectiveOverdue > 0.009 ? overdueInvoices.length : 0,
      dueSoonCount = effectiveDueSoon > 0.009 ? dueSoonInvoices.length : 0,
      adjustmentNet = adjustments.reduce(
        (sum: number, invoice: Row) =>
          sum + Number(invoice.total_amount || 0),
        0,
      ),
      state = review.review_status || "information_incomplete",
      paymentTarget = [
        deposit,
        balance,
        ...adjustments.filter(
          (invoice: Row) => Number(invoice.total_amount || 0) > 0,
        ),
      ].find(
        (invoice: Row | undefined) =>
          invoice && Number(invoice.remaining || 0) > 0.009,
      ),
      actionAmount = paymentTarget
        ? Math.round(
            Math.min(Number(paymentTarget.remaining || 0), accountOutstanding) *
              100,
          ) / 100
        : 0;
    let status = "Not submitted";
    let statusTone = "neutral";
    if (Number(workflow.overpayment || 0) > 0) {
      status = "Overpayment review";
      statusTone = "needs-action";
    } else if (state === "awaiting_admin") {
      status = "Needs approval";
      statusTone = "needs-action";
    } else if (state === "approved_payment_open") {
      if (accountOutstanding <= 0.009 && teamInvoices.length) {
        status = "Paid";
        statusTone = "paid";
      } else if (overdueCount > 0) {
        status = "Overdue";
        statusTone = "overdue";
      } else if (accountOutstanding > 0.009) {
        status = "Payment due";
        statusTone = "needs-action";
      } else {
        status = "Invoice not issued";
        statusTone = "neutral";
      }
    } else if (state === "changes_requested") {
      status = "Changes requested";
      statusTone = "neutral";
    } else if (state !== "information_incomplete") {
      status = String(state).replaceAll("_", " ");
      status = status.charAt(0).toUpperCase() + status.slice(1);
      statusTone = "neutral";
    }
    return {
      review,
      team,
      workflow,
      teamInvoices,
      deposit,
      balance,
      adjustments,
      adjustmentNet,
      accountOutstanding,
      effectiveOverdue,
      effectiveDueSoon,
      overdueCount,
      dueSoonCount,
      paymentTarget,
      actionAmount,
      status,
      statusTone,
      financialComplete:
        teamInvoices.length > 0 && accountOutstanding <= 0.009,
    };
  });

  const outstanding = accountRows.reduce(
      (sum: number, account: Row) => sum + account.accountOutstanding,
      0,
    ),
    overdueAmount = accountRows.reduce(
      (sum: number, account: Row) => sum + account.effectiveOverdue,
      0,
    ),
    dueSoonAmount = accountRows.reduce(
      (sum: number, account: Row) => sum + account.effectiveDueSoon,
      0,
    ),
    overdueTeamCount = accountRows.filter(
      (account: Row) => account.effectiveOverdue > 0.009,
    ).length,
    dueSoonTeamCount = accountRows.filter(
      (account: Row) => account.effectiveDueSoon > 0.009,
    ).length,
    outstandingTeamCount = accountRows.filter(
      (account: Row) => account.accountOutstanding > 0.009,
    ).length;

  const visibleAccounts = accountRows.filter((account: Row) => {
    const search = accountSearch.trim().toLowerCase();
    const matchesSearch =
      !search ||
      String(account.team.name || account.review.name || "")
        .toLowerCase()
        .includes(search);
    const matchesFilter =
      accountFilter === "all" ||
      (accountFilter === "needs_review" &&
        account.review.review_status === "awaiting_admin") ||
      (accountFilter === "overdue" && account.overdueCount > 0) ||
      (accountFilter === "due_soon" && account.dueSoonCount > 0) ||
      (accountFilter === "outstanding" &&
        account.accountOutstanding > 0.009);
    return matchesSearch && matchesFilter;
  });
  const visibleInvoices = invoices
    .filter((invoice: Row) => {
      const search = invoiceSearch.trim().toLowerCase();
      const matchesSearch =
        !search ||
        [
          invoice.invoice_number,
          invoice.team_name,
          invoice.invoice_type,
        ]
          .join(" ")
          .toLowerCase()
          .includes(search);
      const matchesFilter =
        invoiceFilter === "all" ||
        (invoiceFilter === "outstanding" && invoice.remaining > 0.009) ||
        (invoiceFilter === "overdue" && isInvoiceOverdue(invoice)) ||
        (invoiceFilter === "paid" &&
          Number(invoice.total_amount || 0) > 0 &&
          invoice.remaining <= 0.009);
      const matchesTeam =
        invoiceTeamFilter === "all" ||
        String(invoice.team_id) === invoiceTeamFilter;
      const matchesType =
        invoiceTypeFilter === "all" ||
        invoice.invoice_type === invoiceTypeFilter;
      const dueDate = String(invoice.due_at || "").slice(0, 10);
      const matchesDate =
        (!invoiceDateFrom || (dueDate && dueDate >= invoiceDateFrom)) &&
        (!invoiceDateTo || (dueDate && dueDate <= invoiceDateTo));
      return matchesSearch && matchesFilter && matchesTeam && matchesType && matchesDate;
    })
    .sort((a: Row, b: Row) =>
      String(a.due_at || "9999-12-31").localeCompare(
        String(b.due_at || "9999-12-31"),
      ),
    );
  const visiblePayments = payments.filter((payment: Row) => {
    const teamName =
      payment.team_name ||
      teams.data.find((team: Row) => team.id === payment.team_id)?.name ||
      "";
    const matchesSearch = [
      teamName,
      payment.invoice_number,
      payment.method,
      payment.reference,
      payment.note,
    ]
      .join(" ")
      .toLowerCase()
      .includes(paymentSearch.trim().toLowerCase());
    const teamId = String(payment.team_id || "");
    const method = String(payment.method || "BANK_TRANSFER");
    const receivedDate = String(payment.received_at || "").slice(0, 10);
    return (
      matchesSearch &&
      (paymentTeamFilter === "all" || teamId === paymentTeamFilter) &&
      (paymentMethodFilter === "all" || method === paymentMethodFilter) &&
      (!paymentDateFrom || (receivedDate && receivedDate >= paymentDateFrom)) &&
      (!paymentDateTo || (receivedDate && receivedDate <= paymentDateTo))
    );
  });
  const teamOptions = teams.data.slice().sort((a: Row, b: Row) =>
    String(a.name || "").localeCompare(String(b.name || "")),
  );
  const paymentMethods = Array.from(
    new Set(payments.map((payment: Row) => String(payment.method || "BANK_TRANSFER"))),
  ).sort();

  async function record(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    try {
      const body: any = Object.fromEntries(new FormData(e.currentTarget));
      body.method = "BANK_TRANSFER";
      body.reference =
        body.reference ||
        editing?.reference ||
        invoices.find((invoice: Row) => invoice.id === editing?.invoice_id)
          ?.invoice_number ||
        "";
      body.idempotency_key = crypto.randomUUID();
      await api("/finance/record-payment", {
        method: "POST",
        body: JSON.stringify(body),
      });
      setEditing(null);
      toast.success("Payment recorded");
      finance.load();
      reviews.load();
    } catch (error: unknown) {
      toast.error(errorMessage(error));
    }
  }
  useEffect(() => {
    if (editing?.form !== "payment") return;
    const reference =
      invoices.find((invoice: Row) => invoice.id === editing.invoice_id)
        ?.invoice_number || "";
    if (!reference) return;
    requestAnimationFrame(() => {
      const input = document.querySelector<HTMLInputElement>(
        'input[name="reference"]',
      );
      if (input) {
        input.value = reference;
        input.defaultValue = reference;
      }
    });
  }, [editing]);
  async function approveReview(review: Row) {
    setBusyTeam(review.id);
    try {
      await api("/team-review/admin", {
        method: "POST",
        body: JSON.stringify({ team_id: review.id, action: "approve" }),
      });
      toast.success("Team confirmation approved and payment opened");
      reviews.load();
      finance.load();
    } catch (error: unknown) {
      toast.error(errorMessage(error));
    } finally {
      setBusyTeam(null);
    }
  }
  async function resolveReviewFlag(flag: Row) {
    setResolvingFlag(String(flag.id));
    try {
      await api("/finance/review-flags/resolve", {
        method: "POST",
        body: JSON.stringify({ flag_id: flag.id }),
      });
      toast.success("Finance review item resolved");
      finance.load();
    } catch (error: unknown) {
      toast.error(errorMessage(error));
    } finally {
      setResolvingFlag(null);
    }
  }
  async function saveSettings(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    try {
      await api("/finance/settings", {
        method: "POST",
        body: JSON.stringify(Object.fromEntries(new FormData(e.currentTarget))),
      });
      toast.success("Finance settings saved");
      finance.load();
    } catch (error: unknown) {
      toast.error(errorMessage(error));
    }
  }
  async function resetPayments() {
    const password = window.prompt(
      "Enter an admin password to reset all payment records",
    );
    if (!password) return;
    try {
      const result = await api("/finance/reset", {
        method: "POST",
        body: JSON.stringify({ password }),
      });
      toast.success(
        String(
          Number(result.deleted?.invoices || 0) +
            Number(result.deleted?.financePayments || 0) +
            Number(result.deleted?.legacyPayments || 0),
        ) + " payment records reset",
      );
      finance.load();
      reviews.load();
    } catch (error: unknown) {
      toast.error(errorMessage(error));
    }
  }
  function openAccounts(filter: typeof accountFilter) {
    setTab("accounts");
    setAccountFilter(filter);
    setAccountSearch("");
  }
  function invoiceTypeLabel(type: string) {
    const labels: Record<string, string> = {
      DEPOSIT: "Fixed deposit · €1,560",
      BALANCE: "Final payment",
      ROOM_ADJUSTMENT: "Room adjustment",
      ROOM_CREDIT: "Room credit",
      PARTICIPATION: "Participation",
    };
    return labels[type] || String(type || "Invoice").replaceAll("_", " ");
  }
  function invoiceStatus(invoice: Row) {
    if (
      invoice.invoice_type === "ROOM_CREDIT" ||
      Number(invoice.total_amount || 0) < 0
    )
      return { label: "Credit note", tone: "credit" };
    if (invoice.remaining <= 0.009)
      return { label: "Paid", tone: "paid" };
    if (isInvoiceOverdue(invoice))
      return { label: "Overdue", tone: "overdue" };
    return { label: "Outstanding", tone: "needs-action" };
  }
  function localToday() {
    const date = new Date();
    return [
      date.getFullYear(),
      String(date.getMonth() + 1).padStart(2, "0"),
      String(date.getDate()).padStart(2, "0"),
    ].join("-");
  }

  const settings = finance.data?.settings || {};

  return (
    <section className="admin-finance-simple">
      <div className="admin-finance-header">
        <div>
          <span className="eyebrow">Administration</span>
          <h2>Finance</h2>
          <p>
            Review team confirmations, track invoices, and record payments.
          </p>
        </div>
      </div>

      <div className="admin-finance-cards">
        <button
          type="button"
          className="admin-finance-stat"
          onClick={() => openAccounts("needs_review")}
        >
          <small>Needs approval</small>
          <b>{waiting}</b>
          <span>Team confirmations waiting for review</span>
        </button>
        <button
          type="button"
          className="admin-finance-stat"
          onClick={() => openAccounts("overdue")}
        >
          <small>Overdue</small>
          <b>{fmtMoney(overdueAmount)}</b>
          <span>{overdueTeamCount} team accounts with overdue balances</span>
        </button>
        <button
          type="button"
          className="admin-finance-stat"
          onClick={() => openAccounts("due_soon")}
        >
          <small>Due within 60 days</small>
          <b>{fmtMoney(dueSoonAmount)}</b>
          <span>{dueSoonTeamCount} team accounts coming due</span>
        </button>
        <button
          type="button"
          className="admin-finance-stat"
          onClick={() => openAccounts("outstanding")}
        >
          <small>Outstanding</small>
          <b>{fmtMoney(outstanding)}</b>
          <span>{outstandingTeamCount} team accounts with a balance</span>
        </button>
      </div>

      <nav className="admin-finance-tabs" aria-label="Finance views">
        {([
          ["accounts", "Team accounts"],
          ["invoices", "Invoices"],
          ["payments", "Payment history"],
          ["settings", "Settings"],
        ] as const).map(([key, label]) => (
          <button
            key={key}
            type="button"
            aria-pressed={tab === key}
            className={tab === key ? "active" : ""}
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </nav>

      {tab === "accounts" && (
        <section className="panel admin-finance-view">
          <div className="panelhead">
            <div>
              <h3>Team accounts</h3>
              <small>
                Check the next payment action, balances, due dates, and room adjustments by team.
              </small>
            </div>
          </div>
          {reviewFlags.length > 0 && (
            <div className="admin-finance-review-flags" aria-labelledby="finance-review-flags-title">
              <div className="panelhead">
                <div>
                  <h4 id="finance-review-flags-title">Finance items for review</h4>
                  <small>Check legacy invoice differences and overpayments before resolving them.</small>
                </div>
                <Badge>{reviewFlags.length} open</Badge>
              </div>
              {reviewFlags.map((flag: Row) => (
                <article className="review-status-banner warning" key={flag.id}>
                  <div>
                    <strong>{flag.team_name || "Team"} · {String(flag.flag_type || "Review item").replaceAll("_", " ")}</strong>
                    <span>
                      {flag.invoice_id ? "Invoice " + flag.invoice_id + " · " : ""}
                      Amount to review: {fmtMoney(Number(flag.amount || 0))}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn"
                    disabled={resolvingFlag === String(flag.id)}
                    onClick={() => void resolveReviewFlag(flag)}
                  >
                    {resolvingFlag === String(flag.id) ? "Saving…" : "Mark reviewed"}
                  </button>
                </article>
              ))}
            </div>
          )}
          <div className="admin-finance-toolbar">
            <label className="admin-finance-search">
              <Search size={17} aria-hidden="true" />
              <input
                type="search"
                aria-label="Search team accounts"
                placeholder="Search teams"
                value={accountSearch}
                onChange={(event) => setAccountSearch(event.target.value)}
              />
            </label>
            <label className="admin-finance-filter">
              <span>Show</span>
              <select
                aria-label="Filter team accounts"
                value={accountFilter}
                onChange={(event) =>
                  setAccountFilter(event.target.value as typeof accountFilter)
                }
              >
                <option value="all">All teams</option>
                <option value="needs_review">Needs approval</option>
                <option value="overdue">Overdue</option>
                <option value="due_soon">Due within 60 days</option>
                <option value="outstanding">Outstanding balance</option>
              </select>
            </label>
          </div>
          <div className="admin-finance-table-scroll">
            <table className="admin-finance-table">
              <caption className="sr-only">
                Team payment accounts, balances, due dates, and available actions
              </caption>
              <thead>
                <tr>
                  <th scope="col">Team</th>
                  <th scope="col">Status</th>
                  <th scope="col">Fixed deposit</th>
                  <th scope="col">Final payment</th>
                  <th scope="col">Room adjustments</th>
                  <th scope="col">Outstanding</th>
                  <th scope="col">Next action</th>
                </tr>
              </thead>
              <tbody>
                {visibleAccounts.map((account: Row) => (
                  <tr key={account.review.id}>
                    <td>
                      <div className="admin-finance-team-cell">
                        <TeamMark team={account.team} />
                        <b>{account.team.name || account.review.name}</b>
                        <small className="admin-finance-cell-note">
                          {account.workflow.current_delegation_size || 0} members · {account.workflow.player_count || 0} players · {account.workflow.assigned_assistant_count || 0} assigned assistants · {account.workflow.unassigned_assistant_count || 0} unassigned
                        </small>
                        <small className="admin-finance-cell-note">
                          Delegation {String(account.workflow.delegation_status || "DRAFT").replaceAll("_", " ")} · assistants {String(account.workflow.assistant_details_status || "INCOMPLETE").toLowerCase()}{account.workflow.assistant_review_required ? " · review required" : ""}
                        </small>
                      </div>
                    </td>
                    <td>
                      <span
                        className={
                          "admin-finance-status " + account.statusTone
                        }
                      >
                        {account.status}
                      </span>
                      {account.overdueCount > 0 && (
                        <small className="admin-finance-cell-note">
                          {account.overdueCount} overdue invoice
                          {account.overdueCount === 1 ? "" : "s"}
                        </small>
                      )}
                    </td>
                    <td>
                      <b>{fmtMoney(account.workflow.deposit_paid || 0)} / {fmtMoney(1560)}</b>
                      <small>Fixed · due 1 February 2027 · {String(account.workflow.deposit_status || "Pending")}</small>
                    </td>
                    <td>
                      <b>{fmtMoney(account.workflow.estimated_remaining_balance ?? 0)}</b>
                      <small>{account.workflow.delegation_status === "CONFIRMED" ? "Confirmed" : "Estimated"} · due 1 March 2027</small>
                    </td>
                    <td>
                      {account.adjustments.length ? (
                        <>
                          <b>{fmtMoney(account.adjustmentNet)}</b>
                          <small>
                            {account.adjustments.length} invoice
                            {account.adjustments.length === 1 ? "" : "s"} or credit
                          </small>
                        </>
                      ) : (
                        <small>None</small>
                      )}
                    </td>
                    <td>
                      <b>{fmtMoney(account.accountOutstanding)}</b>
                      <small>
                        {account.financialComplete
                          ? "Account settled"
                          : account.overdueCount
                            ? "Payment overdue"
                            : "Still to pay"}
                      </small>
                    </td>
                    <td>
                      {account.review.review_status === "awaiting_admin" ? (
                        <button
                          type="button"
                          className="btn primary admin-finance-row-action"
                          disabled={busyTeam === account.review.id}
                          onClick={() => approveReview(account.review)}
                        >
                          {busyTeam === account.review.id
                            ? "Approving…"
                            : "Approve & open payment"}
                        </button>
                      ) : account.paymentTarget && account.actionAmount > 0.009 ? (
                        <button
                          type="button"
                          className="btn admin-finance-row-action"
                          onClick={() =>
                            setEditing({
                              form: "payment",
                              invoice_id: account.paymentTarget.id,
                              outstanding: account.actionAmount,
                            })
                          }
                        >
                          Record payment
                        </button>
                      ) : (
                        <span className="admin-finance-no-action">—</span>
                      )}
                    </td>
                  </tr>
                ))}
                {!visibleAccounts.length && (
                  <tr>
                    <td colSpan={7}>
                      <p className="admin-finance-empty">
                        {accountRows.length
                          ? "No teams match this search or filter."
                          : "No team confirmations have been submitted yet."}
                      </p>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {tab === "invoices" && (
        <section className="panel admin-finance-view">
          <div className="panelhead">
            <div>
              <h3>Invoices and credit notes</h3>
              <small>Search the full invoice list and see paid and unpaid balances.</small>
            </div>
          </div>
          <div className="admin-finance-toolbar">
            <label className="admin-finance-search">
              <Search size={17} aria-hidden="true" />
              <input
                type="search"
                aria-label="Search invoices"
                placeholder="Search teams or invoice numbers"
                value={invoiceSearch}
                onChange={(event) => setInvoiceSearch(event.target.value)}
              />
            </label>
            <label className="admin-finance-filter">
              <span>Status</span>
              <select
                aria-label="Filter invoices by status"
                value={invoiceFilter}
                onChange={(event) =>
                  setInvoiceFilter(event.target.value as typeof invoiceFilter)
                }
              >
                <option value="all">All invoices</option>
                <option value="outstanding">Outstanding</option>
                <option value="overdue">Overdue</option>
                <option value="paid">Paid</option>
              </select>
            </label>
            <label className="admin-finance-filter">
              <span>Team</span>
              <select
                aria-label="Filter invoices by team"
                value={invoiceTeamFilter}
                onChange={(event) => setInvoiceTeamFilter(event.target.value)}
              >
                <option value="all">All teams</option>
                {teamOptions.map((team: Row) => (
                  <option key={team.id} value={team.id}>
                    {team.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="admin-finance-filter">
              <span>Type</span>
              <select
                aria-label="Filter invoices by type"
                value={invoiceTypeFilter}
                onChange={(event) => setInvoiceTypeFilter(event.target.value)}
              >
                <option value="all">All types</option>
                <option value="DEPOSIT">Fixed deposit · €1,560</option>
                <option value="BALANCE">Final payment</option>
                <option value="ROOM_ADJUSTMENT">Room adjustment</option>
                <option value="ROOM_CREDIT">Room credit</option>
                <option value="PARTICIPATION">Participation</option>
              </select>
            </label>
            <label className="admin-finance-date-filter">
              <span>Due from</span>
              <input
                type="date"
                aria-label="Invoices due from"
                value={invoiceDateFrom}
                onChange={(event) => setInvoiceDateFrom(event.target.value)}
              />
            </label>
            <label className="admin-finance-date-filter">
              <span>Due to</span>
              <input
                type="date"
                aria-label="Invoices due to"
                value={invoiceDateTo}
                onChange={(event) => setInvoiceDateTo(event.target.value)}
              />
            </label>
          </div>
          <div className="admin-finance-table-scroll">
            <table className="admin-finance-table admin-finance-invoice-table">
              <caption className="sr-only">
                Invoices, credit notes, and outstanding amounts
              </caption>
              <thead>
                <tr>
                  <th scope="col">Team / invoice</th>
                  <th scope="col">Type</th>
                  <th scope="col">Due date</th>
                  <th scope="col">Total</th>
                  <th scope="col">Paid</th>
                  <th scope="col">Outstanding</th>
                  <th scope="col">Status</th>
                  <th scope="col">Action</th>
                </tr>
              </thead>
              <tbody>
                {visibleInvoices.map((invoice: Row) => {
                  const status = invoiceStatus(invoice),
                    teamOutstanding =
                      accountRows.find(
                        (account: Row) => account.review.id === invoice.team_id,
                      )?.accountOutstanding ?? invoice.remaining,
                    recordableAmount =
                      Math.round(
                        Math.min(
                          Number(invoice.remaining || 0),
                          Number(teamOutstanding || 0),
                        ) * 100,
                      ) / 100;
                  return (
                    <tr key={invoice.id}>
                      <td>
                        <b>{invoice.team_name || "Team"}</b>
                        <small>{invoice.invoice_number}</small>
                      </td>
                      <td>{invoiceTypeLabel(invoice.invoice_type)}</td>
                      <td>{fmtDate(invoice.due_at)}</td>
                      <td>{fmtMoney(invoice.total_amount)}</td>
                      <td>{fmtMoney(invoice.paid)}</td>
                      <td>
                        {invoice.invoice_type === "ROOM_CREDIT" ||
                        Number(invoice.total_amount || 0) < 0
                          ? "—"
                          : fmtMoney(invoice.remaining)}
                      </td>
                      <td>
                        <span
                          className={
                            "admin-finance-status " + status.tone
                          }
                        >
                          {status.label}
                        </span>
                      </td>
                      <td>
                        {recordableAmount > 0.009 &&
                        Number(invoice.total_amount || 0) > 0 ? (
                          <button
                            type="button"
                            className="btn admin-finance-row-action"
                            onClick={() =>
                              setEditing({
                                form: "payment",
                                invoice_id: invoice.id,
                                outstanding: recordableAmount,
                              })
                            }
                          >
                            Record payment
                          </button>
                        ) : (
                          <span className="admin-finance-no-action">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {!visibleInvoices.length && (
                  <tr>
                    <td colSpan={8}>
                      <p className="admin-finance-empty">
                        {invoices.length
                          ? "No invoices match this search or filter."
                          : "No invoices have been issued yet."}
                      </p>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {tab === "payments" && (
        <section className="panel admin-finance-view">
          <div className="panelhead">
            <div>
              <h3>Payment history</h3>
              <small>Recorded payments, references, and receipt dates.</small>
            </div>
          </div>
          <div className="admin-finance-toolbar">
            <label className="admin-finance-search">
              <Search size={17} aria-hidden="true" />
              <input
                type="search"
                aria-label="Search payment history"
                placeholder="Search teams, invoices, or references"
                value={paymentSearch}
                onChange={(event) => setPaymentSearch(event.target.value)}
              />
            </label>
            <label className="admin-finance-filter">
              <span>Team</span>
              <select
                aria-label="Filter payments by team"
                value={paymentTeamFilter}
                onChange={(event) => setPaymentTeamFilter(event.target.value)}
              >
                <option value="all">All teams</option>
                {teamOptions.map((team: Row) => (
                  <option key={team.id} value={team.id}>
                    {team.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="admin-finance-filter">
              <span>Method</span>
              <select
                aria-label="Filter payments by method"
                value={paymentMethodFilter}
                onChange={(event) => setPaymentMethodFilter(event.target.value)}
              >
                <option value="all">All methods</option>
                {paymentMethods.map((method: string) => (
                  <option key={method} value={method}>
                    {method.replaceAll("_", " ")}
                  </option>
                ))}
              </select>
            </label>
            <label className="admin-finance-date-filter">
              <span>Received from</span>
              <input
                type="date"
                aria-label="Payments received from"
                value={paymentDateFrom}
                onChange={(event) => setPaymentDateFrom(event.target.value)}
              />
            </label>
            <label className="admin-finance-date-filter">
              <span>Received to</span>
              <input
                type="date"
                aria-label="Payments received to"
                value={paymentDateTo}
                onChange={(event) => setPaymentDateTo(event.target.value)}
              />
            </label>
          </div>
          <div className="admin-finance-table-scroll">
            <table className="admin-finance-table admin-finance-payment-table">
              <caption className="sr-only">
                Recorded payment history
              </caption>
              <thead>
                <tr>
                  <th scope="col">Received</th>
                  <th scope="col">Team</th>
                  <th scope="col">Invoice</th>
                  <th scope="col">Method</th>
                  <th scope="col">Reference / note</th>
                  <th scope="col">Amount</th>
                </tr>
              </thead>
              <tbody>
                {visiblePayments.map((payment: Row) => (
                  <tr key={payment.id}>
                    <td>{fmtDate(payment.received_at)}</td>
                    <td>
                      {payment.team_name ||
                        teams.data.find(
                          (team: Row) => team.id === payment.team_id,
                        )?.name ||
                        "Team"}
                    </td>
                    <td>{payment.invoice_number || "—"}</td>
                    <td>{String(payment.method || "—").replaceAll("_", " ")}</td>
                    <td>
                      <b>{payment.reference || "No reference"}</b>
                      {payment.note && <small>{payment.note}</small>}
                    </td>
                    <td>
                      <b>{fmtMoney(payment.amount)}</b>
                    </td>
                  </tr>
                ))}
                {!visiblePayments.length && (
                  <tr>
                    <td colSpan={6}>
                      <p className="admin-finance-empty">
                        {payments.length
                          ? "No payments match this search."
                          : "No payments have been recorded yet."}
                      </p>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {tab === "settings" && (
        <section className="admin-finance-settings-view">
          <section className="panel">
            <div className="panelhead">
              <div>
                <h3>Finance settings</h3>
                <small>
                  Participation fees and tournament deadlines are fixed. Update the organisation and bank transfer details here.
                </small>
              </div>
            </div>
            {finance.data?.settings ? (
              <form
                key={String(settings.updated_at || "finance-settings")}
                className="portal-form admin-finance-settings-form"
                onSubmit={saveSettings}
              >
                <div className="form-help wide">
                  <strong>Fixed participation fee:</strong> €325 per person.
                  <br />
                  <strong>Fixed deposit:</strong> €1,560 due 1 February 2027.
                  <br />
                  <strong>Final Delegation List:</strong> due 15 February 2027.
                  <br />
                  <strong>Final payment:</strong> due 1 March 2027 and based on the confirmed delegation size minus confirmed deposit payments.
                  <br />
                  <strong>Assistant details:</strong> due 1 April 2027.
                </div>
                <Field
                  label="Legal organization name"
                  name="legal_name"
                  defaultValue={settings.legal_name || ""}
                />
                <Field
                  label="Invoice address"
                  name="address"
                  defaultValue={settings.address || ""}
                />
                <Field
                  label="VAT number"
                  name="vat_number"
                  defaultValue={settings.vat_number || ""}
                />
                <Field
                  label="Finance contact email"
                  name="email"
                  type="email"
                  defaultValue={settings.email || ""}
                />
                <Field
                  label="IBAN"
                  name="iban"
                  defaultValue={settings.iban || ""}
                  required
                />
                <Field
                  label="Bank name"
                  name="bank_name"
                  defaultValue={settings.bank_name || ""}
                  required
                />
                <Field
                  label="BIC"
                  name="bic"
                  defaultValue={settings.bic || ""}
                />
                <div className="form-actions">
                  <button type="reset" className="btn">
                    Reset changes
                  </button>
                  <button type="submit" className="btn primary">
                    Save settings
                  </button>
                </div>
              </form>
            ) : (
              <p className="admin-finance-empty">Loading finance settings…</p>
            )}
          </section>
          <section className="panel admin-finance-danger-zone">
            <div>
              <h3>Danger zone</h3>
              <p>
                Resetting payment data permanently deletes invoices and payment history.
                This action cannot be undone.
              </p>
            </div>
            <Confirm
              title="Reset all payment records?"
              text="This permanently deletes invoices, recorded finance payments and legacy payment records. This cannot be undone."
              onConfirm={resetPayments}
            >
              <button className="btn danger" type="button">
                Reset payment data
              </button>
            </Confirm>
          </section>
        </section>
      )}

      {editing?.form === "payment" && (
        <Modal
          title="Record payment"
          open
          onOpenChange={() => setEditing(null)}
        >
          <form className="portal-form" onSubmit={record}>
            <input type="hidden" name="invoice_id" value={editing.invoice_id} />
            <p className="form-help wide">
              Outstanding amount: {fmtMoney(editing.outstanding)}. You can enter a partial payment.
            </p>
            <Field
              label="Amount received (€)"
              name="amount"
              type="number"
              min={0.01}
              step={0.01}
              defaultValue={editing.outstanding}
              required
            />
            <Field
              label="Method"
              name="method"
              children={
                <select name="method">
                  <option value="BANK_TRANSFER">Bank transfer</option>
                </select>
              }
            />
            <Field label="Payment reference" name="reference" />
            <Field
              label="Date received"
              name="received_at"
              type="date"
              defaultValue={localToday()}
              required
            />
            <Field label="Internal note" name="note" />
            <FormButtons busy={false} onCancel={() => setEditing(null)} />
          </form>
        </Modal>
      )}
    </section>
  );
}

function TeamPaymentsSimple({
  finance,
  approval,
}: {
  finance: Row;
  approval: Row;
}) {
  const invoices = finance.invoices || [];
  const payments = finance.payments || [];
  const settings = finance.settings || {};
  const status = approval.team?.review_status || approval.review_status || "information_incomplete";
  const teamId = String(approval.team?.id || approval.id || "");
  const summary = (finance.team_summaries || []).find((item: Row) => String(item.team_id) === teamId) || {};
  const delegationStatus = String(summary.delegation_status || "DRAFT");
  const delegationConfirmed = delegationStatus === "CONFIRMED";
  const delegationSize = Number(summary.confirmed_delegation_size ?? summary.current_delegation_size ?? approval.members?.length ?? 0);
  const unitPrice = 325;
  const participationTotal = Number(summary.total_participation_fee ?? delegationSize * unitPrice);
  const deposit = invoices.find((item: Row) => item.invoice_type === "DEPOSIT" && item.status !== "cancelled");
  const balance = invoices.find((item: Row) => item.invoice_type === "BALANCE" && item.status !== "cancelled");
  const adjustmentInvoices = invoices.filter((item: Row) => ["ROOM_ADJUSTMENT", "ROOM_CREDIT"].includes(item.invoice_type) && item.status !== "cancelled");
  const depositPayments = deposit ? payments.filter((payment: Row) => payment.invoice_id === deposit.id) : [];
  const balancePayments = balance ? payments.filter((payment: Row) => payment.invoice_id === balance.id) : [];
  const depositPaid = Number(summary.deposit_paid ?? depositPayments.reduce((sum: number, payment: Row) => sum + Number(payment.amount || 0), 0));
  const balancePaid = Number(summary.balance_paid ?? balancePayments.reduce((sum: number, payment: Row) => sum + Number(payment.amount || 0), 0));
  const depositAmount = 1560;
  const balanceAmount = Number(balance?.total_amount ?? summary.estimated_remaining_balance ?? Math.max(0, participationTotal - depositPaid));
  const depositComplete = depositPaid >= depositAmount;
  const confirmedBalanceAmount = Math.max(0, participationTotal - depositPaid);
  const balanceComplete = delegationConfirmed && (confirmedBalanceAmount <= 0 || (balance && balancePaid >= Number(balance.total_amount || confirmedBalanceAmount)));
  const totalPaid = Number(summary.total_paid ?? payments.reduce((sum: number, payment: Row) => sum + Number(payment.amount || 0), 0));
  const outstandingTotal = Number(summary.total_outstanding ?? Math.max(0, participationTotal - totalPaid));
  const overpayment = Number(summary.overpayment || 0);
  const dueDate = "2027-02-01";
  const finalDueDate = "2027-03-01";
  const depositStatus = depositComplete ? "Paid" : summary.deposit_status === "Overdue" ? "Overdue" : depositPaid > 0 ? "Partially paid" : "Pending";
  const balanceStatus = balanceComplete ? "Paid" : summary.balance_status === "Overdue" ? "Overdue" : delegationConfirmed && depositComplete && balanceAmount > 0 ? "Pending" : "Locked";
  const paymentOpen = status === "approved_payment_open" && Boolean(deposit);
  const phase = !paymentOpen ? status === "awaiting_admin" ? "admin" : "review" : !depositComplete ? "deposit" : !delegationConfirmed ? "delegation" : balanceComplete ? "complete" : "balance";
  const copyPaymentDetail = async (value: string, label: string) => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard access is unavailable");
      await navigator.clipboard.writeText(value);
      toast.success(label + " copied");
    } catch {
      toast.error("Could not copy " + label.toLowerCase());
    }
  };
  const bankTransferDetails = (invoiceNumber: string | null | undefined, fallbackReference: string) => {
    if (!settings.iban) return <p className="team-payment-muted">Bank transfer details are currently unavailable. Please contact PCF BATTLE.</p>;
    const reference = invoiceNumber || fallbackReference;
    return (
      <>
        <dl>
          <dt>Account holder</dt><dd>{settings.legal_name || "Team Belgium Powerchair Hockey VZW"}</dd>
          <dt>Bank name</dt><dd>{settings.bank_name || "—"}</dd>
          <dt>IBAN</dt><dd>{settings.iban}</dd>
          <dt>BIC</dt><dd>{settings.bic || "—"}</dd>
          <dt>Reference</dt><dd>{reference}</dd>
        </dl>
        <div className="payment-copy-actions">
          <button className="payment-copy-button" type="button" onClick={() => void copyPaymentDetail(settings.iban, "IBAN")}>Copy IBAN</button>
          <button className="payment-copy-button" type="button" onClick={() => void copyPaymentDetail(reference, "Reference")}>Copy reference</button>
        </div>
      </>
    );
  };
  const step = (key: string, label: string, detail: string, state: "done" | "current" | "locked") => (
    <div className={"payment-step " + state}>
      <span className="payment-step-marker">{state === "done" ? "✓" : key}</span>
      <div><b>{label}</b><small>{detail}</small></div>
    </div>
  );
  const registrationApproved = status === "approved_payment_open";
  const finalListDetail = delegationConfirmed ? "Approved" : delegationStatus === "PENDING_APPROVAL" ? "Submitted and awaiting approval" : "Submit by 15 February 2027";
  const finalListState = delegationConfirmed ? "done" : delegationStatus === "PENDING_APPROVAL" ? "current" : "current";
  const remainingLabel = delegationConfirmed ? "Confirmed Remaining Balance" : "Estimated Remaining Balance";
  const confirmedRemaining = Math.max(0, participationTotal - depositPaid);
  const visibleInvoiceIds = new Set([deposit?.id, balance?.id, ...adjustmentInvoices.map((invoice: Row) => invoice.id)].filter(Boolean));
  const scopedPayments = payments.filter((payment: Row) => visibleInvoiceIds.has(payment.invoice_id));
  const adjustmentPaid = scopedPayments.filter((payment: Row) => adjustmentInvoices.some((invoice: Row) => invoice.id === payment.invoice_id)).reduce((sum: number, payment: Row) => sum + Number(payment.amount || 0), 0);
  const creditAvailable = adjustmentInvoices.filter((invoice: Row) => invoice.invoice_type === "ROOM_CREDIT").reduce((sum: number, invoice: Row) => sum + Math.abs(Number(invoice.total_amount || 0)), 0);
  return (
    <section className="team-payments-simple">
      <div className="team-payment-hero">
        <div>
          <span className="eyebrow">PCF BATTLE payment</span>
          <h2>Your payment plan</h2>
          <p>Fixed deposit, confirmed delegation fee and any separate room adjustment.</p>
        </div>
        <span className={"status-pill " + (phase === "complete" ? "confirmed" : "pending")}>
          {phase === "complete" ? "Completed" : phase === "admin" ? "Awaiting Admin approval" : phase === "review" ? "Registration review" : phase === "deposit" ? depositStatus : phase === "delegation" ? "Final list approval" : "Final payment"}
        </span>
      </div>
      <div className="payment-progress" aria-label="Payment progress">
        {step("1", "Registration approval", registrationApproved ? "Approved" : status === "awaiting_admin" ? "Awaiting approval" : "Complete Team Confirmation", registrationApproved ? "done" : "current")}
        {step("2", "Fixed deposit", "€1,560 · due 1 February 2027", depositComplete ? "done" : paymentOpen ? "current" : "locked")}
        {step("3", "Final Delegation List", finalListDetail, finalListState)}
        {step("4", "Final payment", "Based on the confirmed delegation · due 1 March 2027", balanceComplete ? "done" : delegationConfirmed && depositComplete ? "current" : "locked")}
      </div>
      <div className="team-payment-breakdown payment-summary">
        <article>
          <small>Participation fee</small>
          <b>{fmtMoney(unitPrice)} per person</b>
          <span>{delegationSize} {delegationConfirmed ? "confirmed" : "current"} delegation members · {fmtMoney(participationTotal)} total</span>
        </article>
        <article>
          <small>Total paid</small>
          <b>{fmtMoney(totalPaid)}</b>
          <span>Payments recorded by PCF BATTLE</span>
        </article>
        <article>
          <small>{overpayment > 0 ? "Overpayment under review" : "Total outstanding"}</small>
          <b>{fmtMoney(overpayment > 0 ? overpayment : outstandingTotal)}</b>
          <span>{overpayment > 0 ? "PCF BATTLE will review the account" : "Includes any separate room adjustment"}</span>
        </article>
      </div>
      {overpayment > 0 && <div className="review-status-banner warning"><strong>Payment review needed</strong><span>Your confirmed payments exceed the current participation fee by {fmtMoney(overpayment)}. PCF BATTLE will review this amount.</span></div>}
      {!paymentOpen && (
        <div className="team-payment-locked">
          <h3>{status === "awaiting_admin" ? "Your information is waiting for Admin approval" : "Complete Team Confirmation first"}</h3>
          <p>{status === "awaiting_admin" ? "Once approved, the fixed deposit invoice will appear here. Your delegation can still change after the deposit is paid." : "The fixed deposit payment request will appear here after Admin approves your Team Confirmation."}</p>
        </div>
      )}
      <section className={"team-payment-card payment-stage-card " + (phase === "deposit" ? "current" : depositComplete ? "completed" : "")}>
        <div className="team-payment-card-head">
          <div><span className="eyebrow">Payment 1</span><h3>Fixed deposit</h3></div>
          <span className={"status-pill " + (depositComplete ? "confirmed" : "pending")}>{depositStatus}</span>
        </div>
        <div className="team-payment-amount"><span>Fixed amount based on 16 members</span><strong>{fmtMoney(depositAmount)}</strong></div>
        <div className="team-payment-meta">
          <span>Deadline<b>{fmtDate(dueDate)}</b></span>
          <span>Paid<b>{fmtMoney(depositPaid)}</b></span>
          <span>Outstanding<b>{fmtMoney(Math.max(0, depositAmount - depositPaid))}</b></span>
        </div>
        <p className="team-payment-muted">The deposit is calculated based on the maximum delegation size of 16 members. Your delegation size can still be modified until 15 February 2027.</p>
        {paymentOpen && !depositComplete && <div className="bank-transfer-box"><h4>How to pay the deposit</h4><p>Transfer the fixed deposit using the details below. Include the invoice reference with your payment.</p>{bankTransferDetails(deposit?.invoice_number, "PCF-BATTLE-DEPOSIT")}</div>}
      </section>
      <section className={"team-payment-card payment-stage-card " + (phase === "balance" ? "current" : balanceComplete ? "completed" : !delegationConfirmed ? "locked" : "")}>
        <div className="team-payment-card-head">
          <div><span className="eyebrow">Payment 2</span><h3>Final payment</h3></div>
          <span className={"status-pill " + (balanceComplete ? "confirmed" : "pending")}>{balanceStatus}</span>
        </div>
        <div className="team-payment-amount"><span>{remainingLabel}</span><strong>{fmtMoney(confirmedRemaining)}</strong></div>
        <div className="team-payment-meta">
          <span>Deadline<b>{fmtDate(finalDueDate)}</b></span>
          <span>Delegation<b>{delegationSize} people</b></span>
          <span>Deposit paid<b>{fmtMoney(depositPaid)}</b></span>
        </div>
        {!delegationConfirmed && <p className="team-payment-muted">The remaining balance is an estimate based on your current delegation size. The final amount will be confirmed once your Final Delegation List has been approved.</p>}
        {delegationConfirmed && <p className="team-payment-muted">The confirmed remaining balance is calculated from your confirmed delegation size minus the deposit payment recorded by PCF BATTLE.</p>}
        {!depositComplete && <p className="team-payment-muted balance-lock-note">The final payment request becomes available after PCF BATTLE has recorded the fixed deposit.</p>}
        {delegationConfirmed && depositComplete && !balanceComplete && balanceAmount > 0 && paymentOpen && <div className="bank-transfer-box"><h4>How to pay the final amount</h4><p>Transfer the confirmed remaining balance using the details below. Include the invoice reference with your payment.</p>{bankTransferDetails(balance?.invoice_number, "PCF-BATTLE-BALANCE")}</div>}
      </section>
      {adjustmentInvoices.map((invoice: Row) => {
        const invoicePaid = payments.filter((payment: Row) => payment.invoice_id === invoice.id).reduce((sum: number, payment: Row) => sum + Number(payment.amount || 0), 0);
        const amount = Number(invoice.total_amount || 0);
        const isCredit = invoice.invoice_type === "ROOM_CREDIT" || amount < 0;
        const settled = isCredit || invoicePaid >= amount;
        return (
          <section className={"team-payment-card payment-stage-card " + (settled ? "completed" : "current")} key={invoice.id}>
            <div className="team-payment-card-head"><div><span className="eyebrow">{isCredit ? "Credit note" : "Additional invoice"}</span><h3>Rooming price adjustment</h3></div><span className={"status-pill " + (settled ? "confirmed" : "pending")}>{isCredit ? "Credit issued" : settled ? "Paid" : "Pending"}</span></div>
            <div className="team-payment-amount"><span>{isCredit ? "Credit note · " : "Invoice · "}{invoice.invoice_number}</span><strong>{fmtMoney(Math.abs(amount))}</strong></div>
            {isCredit ? <p className="team-payment-muted">{creditAvailable > adjustmentPaid ? "This credit note is reflected in your account balance and will be reviewed by PCF BATTLE." : "This credit note reduces the remaining amount due."}</p> : <><div className="team-payment-meta"><span>Deadline<b>{fmtDate(invoice.due_at || finalDueDate)}</b></span><span>Paid<b>{fmtMoney(invoicePaid)}</b></span><span>Outstanding<b>{fmtMoney(settled ? 0 : Math.max(0, amount - invoicePaid))}</b></span></div>{!settled && <div className="bank-transfer-box"><h4>How to pay this adjustment</h4><p>Use the invoice reference below. Any issued credit note is reflected in your total account balance.</p>{bankTransferDetails(invoice.invoice_number, "PCF-BATTLE-ROOM-ADJUSTMENT")}</div>}</>}
          </section>
        );
      })}
    </section>
  );
}
function Payments({ refresh }: { refresh: number }) {
  const payments = useData("/payments", refresh),
    teams = useData("/teams", refresh),
    [editing, setEditing] = useState<Row | null | undefined>(undefined);
  const total = payments.data.reduce((a, p) => a + Number(p.amount), 0),
    paid = payments.data
      .filter((p) => p.status === "paid")
      .reduce((a, p) => a + Number(p.amount), 0),
    overdue = payments.data
      .filter(
        (p) =>
          p.status !== "paid" &&
          p.due_date &&
          new Date(p.due_date) < new Date(),
      )
      .reduce((a, p) => a + Number(p.amount), 0),
    teamFinance = teams.data.map((team: Row) => {
      const rows = payments.data.filter((p: Row) => p.team_id === team.id),
        billed = rows.reduce(
          (sum: number, p: Row) => sum + Number(p.amount || 0),
          0,
        ),
        settled = rows
          .filter((p: Row) => p.status === "paid")
          .reduce((sum: number, p: Row) => sum + Number(p.amount || 0), 0);
      return { team, billed, settled, open: billed - settled };
    });
  function exportPayments() {
    const cells = (value: unknown) =>
        `"${String(value ?? "").replaceAll('"', '""')}"`,
      csv = [
        ["Team", "Description", "Amount", "Status", "Due date"],
        ...payments.data.map((p: Row) => [
          teamName(teams.data, p.team_id),
          p.description,
          p.amount,
          p.status,
          p.due_date,
        ]),
      ]
        .map((row) => row.map(cells).join(","))
        .join("\n"),
      url = URL.createObjectURL(
        new Blob([csv], { type: "text/csv;charset=utf-8" }),
      ),
      link = document.createElement("a");
    link.href = url;
    link.download = "pcf-battle-payments.csv";
    link.click();
    URL.revokeObjectURL(url);
  }
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const b: any = Object.fromEntries(new FormData(e.currentTarget));
    b.amount = Number(b.amount);
    try {
      editing?.id
        ? await api(`/payments/${editing.id}`, {
            method: "PUT",
            body: JSON.stringify(b),
          })
        : await api("/payments", { method: "POST", body: JSON.stringify(b) });
      toast.success("Payment saved");
      setEditing(undefined);
      payments.load();
    } catch (e: unknown) {
      toast.error(errorMessage(e));
    }
  }
  return (
    <>
      <div className="cards cost">
        <article>
          <small>Total invoiced</small>
          <b>{fmtMoney(total)}</b>
        </article>
        <article>
          <small>Paid</small>
          <b>{fmtMoney(paid)}</b>
        </article>
        <article>
          <small>Outstanding</small>
          <b>{fmtMoney(total - paid)}</b>
        </article>
        <article>
          <small>Past due</small>
          <b>{fmtMoney(overdue)}</b>
        </article>
      </div>
      <section className="panel finance-overview">
        <div className="panelhead">
          <div>
            <h3>Team balances</h3>
            <small>Registration and accommodation charges combined</small>
          </div>
        </div>
        <div className="finance-team-grid">
          {teamFinance.map(({ team, billed, settled, open }: any) => (
            <article key={team.id}>
              <TeamMark team={team} />
              <span>
                <b>{team.name}</b>
                <small>
                  {fmtMoney(settled)} of {fmtMoney(billed)} paid
                </small>
                <i>
                  <em
                    style={{
                      width: `${billed ? Math.min(100, (settled / billed) * 100) : 0}%`,
                    }}
                  />
                </i>
              </span>
              <strong>{fmtMoney(open)}</strong>
            </article>
          ))}
        </div>
      </section>
      <section className="panel">
        <div className="panelhead">
          <h3>Payment tracker</h3>
          <div className="row-actions">
            <button className="btn" onClick={exportPayments}>
              <Download /> Export
            </button>
            <button className="btn primary" onClick={() => setEditing(null)}>
              <Plus /> Add payment
            </button>
          </div>
        </div>
        <div className="portal-table">
          {payments.data.map((p) => (
            <div className="portal-row payment-row" key={p.id}>
              <span>
                <b>{teamName(teams.data, p.team_id)}</b>
                <small>{p.description}</small>
              </span>
              <b>{fmtMoney(p.amount)}</b>
              <Badge>{p.status}</Badge>
              <span>{fmtDate(p.due_date)}</span>
              <div className="row-actions">
                {p.status !== "paid" && (
                  <button
                    onClick={async () => {
                      await api(`/payments/${p.id}/remind`, { method: "POST" });
                      toast.success("Reminder recorded");
                    }}
                  >
                    Remind
                  </button>
                )}
                <button onClick={() => setEditing(p)}>Edit</button>
                <Confirm
                  title="Delete payment"
                  text="Delete this payment record?"
                  onConfirm={async () => {
                    await api(`/payments/${p.id}`, { method: "DELETE" });
                    payments.load();
                  }}
                >
                  <button className="danger-link">Delete</button>
                </Confirm>
              </div>
            </div>
          ))}
        </div>
        <Modal
          title={editing?.id ? "Edit payment" : "Add payment"}
          open={editing !== undefined}
          onOpenChange={(v) => !v && setEditing(undefined)}
        >
          <form className="portal-form" onSubmit={save}>
            <Field
              label="Team"
              name="team_id"
              children={
                <select name="team_id" defaultValue={editing?.team_id} required>
                  <option value="">Choose team</option>
                  {teams.data.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              }
            />
            <Field
              label="Amount"
              name="amount"
              type="number"
              defaultValue={editing?.amount || 800}
              required
            />
            <Field
              label="Description"
              name="description"
              defaultValue={editing?.description || "Tournament registration"}
              required
            />
            <Field
              label="Status"
              name="status"
              children={
                <select
                  name="status"
                  defaultValue={editing?.status || "pending"}
                >
                  <option value="pending">Pending</option>
                  <option value="paid">Paid</option>
                  <option value="overdue">Overdue</option>
                </select>
              }
            />
            <Field
              label="Due date"
              name="due_date"
              type="date"
              defaultValue={editing?.due_date}
            />
            <FormButtons busy={false} onCancel={() => setEditing(undefined)} />
          </form>
        </Modal>
      </section>
    </>
  );
}

function TeamsAdminV2({ refresh }: { refresh: number }) {
  const teams = useData("/teams", refresh),
    [editing, setEditing] = useState<Row | null | undefined>(undefined),
    [busy, setBusy] = useState(false),
    [teamStep, setTeamStep] = useState(1),
    [invoiceRequested, setInvoiceRequested] = useState(false),
    [delegationSize, setDelegationSize] = useState(0),
    [wizardRevision, setWizardRevision] = useState(0),
    [stepValid, setStepValid] = useState(false);
  const wizardFormRef = useRef<HTMLFormElement>(null);
  function readStepValidity() {
    const form = wizardFormRef.current;
    if (!form) return;
    const value = (name: string) => String(new FormData(form).get(name) || "").trim();
    const input = form.elements.namedItem("logo_file") as HTMLInputElement | null;
    let valid = true;
    if (teamStep === 1) valid = Boolean(value("name"));
    if (teamStep === 2) valid = Boolean(value("address_country"));
    if (teamStep === 3) valid = Boolean(editing?.logo || input?.files?.length);
    if (teamStep === 4) valid = Boolean(value("contact_person")) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value("contact_email"));
    if (teamStep === 5) { const expected = Number(value("expected_delegation_size")); valid = Number.isInteger(expected) && expected >= 1 && expected <= 16; }
    if (teamStep === 6) valid = !invoiceRequested || (Boolean(value("billing_name")) && Boolean(value("billing_address")) && Boolean(value("billing_postal_code")) && Boolean(value("billing_city")) && Boolean(value("billing_country")));
    if (teamStep === 7) valid = Boolean(value("login_email")) && (editing?.id || String(value("login_password")).length >= 8);
    if (teamStep >= 8) valid = true;
    setStepValid(valid);
  }
  useEffect(() => { readStepValidity(); }, [teamStep, editing, invoiceRequested, wizardRevision]);
  const [teamTab, setTeamTab] = useState("directory");
  useEffect(() => {
    const readTab = () => {
      const value = new URLSearchParams(window.location.search).get("teamTab");
      if (
        ["selected", "registrations", "directory", "invites"].includes(
          value || "",
        )
      )
        setTeamTab(value || "directory");
    };
    readTab();
    window.addEventListener("popstate", readTab);
    return () => window.removeEventListener("popstate", readTab);
  }, []);
  function changeTeamTab(value: string) {
    setTeamTab(value);
    const url = new URL(window.location.href);
    url.searchParams.set("teamTab", value);
    window.history.replaceState({}, "", url);
  }
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const b: any = Object.fromEntries(new FormData(e.currentTarget)),
      logoFile = b.logo_file,
      photoFile = b.team_photo_file;
    b.emergency_contact_phone = combinePhoneNumberWithCode(b.emergency_contact_phone_country_code, b.emergency_contact_phone_number);
    delete b.emergency_contact_phone_country_code;
    delete b.emergency_contact_phone_number;
    const contactEmail = String(b.contact_email || "").trim();
    const expectedDelegation = Number(b.expected_delegation_size);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)) {
      toast.error("Enter a valid contact email address.");
      return;
    }
    if (!Number.isInteger(expectedDelegation) || expectedDelegation < 1 || expectedDelegation > 16) {
      toast.error("Expected delegation size must be a whole number between 1 and 16.");
      return;
    }
    setBusy(true);
    try {
      if (logoFile instanceof File && logoFile.size)
        b.logo = (await uploadFile(logoFile)).url;
      else if (editing?.logo) b.logo = editing.logo;
      if (photoFile instanceof File && photoFile.size)
        b.team_photo = (await uploadFile(photoFile)).url;
      else if (editing?.team_photo) b.team_photo = editing.team_photo;
      delete b.logo_file;
      delete b.team_photo_file;
      const assignedColor = String(b.color_hex || editing?.color || teamColors[teams.data.length % teamColors.length]);
      if (/^#[0-9a-fA-F]{6}$/.test(assignedColor)) b.color = assignedColor;
      delete b.color_hex;
      b.invoice_requested = b.invoice_requested ? 1 : 0;
      if (!b.invoice_requested) {
        b.billing_name = "";
        b.billing_address = "";
        b.vat_number = "";
        b.billing_postal_code = "";
        b.billing_city = "";
        b.billing_country = "";
      }
      const allowedTeamFields = new Set([
        "name", "contact_person", "contact_email",
        "whatsapp", "address", "address_street", "address_number",
        "address_postal_code", "address_city", "address_country", "website",
        "group_id", "expected_delegation_size", "invoice_requested", "billing_address",
        "billing_name", "vat_number", "billing_postal_code", "billing_city",
        "billing_country", "color", "logo", "team_photo", "login_email", "login_password",
        "emergency_contact_name", "emergency_contact_phone",
      ]);
      for (const key of Object.keys(b)) if (!allowedTeamFields.has(key)) delete b[key];
      editing?.id
        ? await api(`/teams/${editing.id}`, {
            method: "PUT",
            body: JSON.stringify(b),
          })
        : await api("/teams", { method: "POST", body: JSON.stringify(b) });
      toast.success(editing?.id ? "Team updated" : "Team and login created");
      setEditing(undefined);
      teams.load();
    } catch (err: unknown) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Tabs
        value={teamTab}
        onValueChange={changeTeamTab}
        className="teams-tabs"
      >
        <TabsList>
          <TabsTrigger value="directory">Team directory</TabsTrigger>
          <TabsTrigger value="registrations">Registered teams</TabsTrigger>
          <TabsTrigger value="selected">Selected teams</TabsTrigger>
          <TabsTrigger value="invites">Invites</TabsTrigger>
        </TabsList>
        <TabsContent value="selected">
          <SelectedRegistrations refresh={refresh} />
        </TabsContent>
        <TabsContent value="registrations">
          <PreRegistrations refresh={refresh} />
        </TabsContent>
        <TabsContent value="invites">
          <Invites refresh={refresh} />
        </TabsContent>
        <TabsContent value="directory">
          <section className="panel teams-directory-panel">
            <div className="panelhead">
              <h3>Registered teams</h3>
              <button className="btn primary" onClick={() => { setTeamStep(1); setInvoiceRequested(false); setDelegationSize(0); setEditing(null); }}>
                <Plus /> Add team
              </button>
            </div>
            <div className="portal-table">
              {teams.data.map((t: Row) => (
                <div className="portal-row team-row" key={t.id}>
                  {t.logo ? (
                    <img className="team-list-logo" src={t.logo} alt="" />
                  ) : (
                    <TeamMark team={t} />
                  )}
                  <span>
                    <b>{t.name}</b>
                    <small>
                      Group {t.group_id || "—"} ·{" "}
                      {t.contact_person || "No contact"}
                    </small>
                  </span>
                  <Badge>Active</Badge>
                  <div className="row-actions">
                    {t.logo && (
                      <a href={t.logo} download target="_blank">
                        <Download /> Logo
                      </a>
                    )}
                    {t.team_photo && (
                      <a href={t.team_photo} download target="_blank">
                        <Download /> Photo
                      </a>
                    )}
                    <a href={`/api/teams/${t.id}/pdf`} download>
                      <Download /> Team PDF
                    </a>
                    <button onClick={() => { setTeamStep(1); setInvoiceRequested(Boolean(t.invoice_requested)); setDelegationSize(Number(t.expected_delegation_size || 0)); setEditing(t); }}>Edit</button>
                    <Confirm
                      title="Delete team"
                      text={`Delete ${t.name}?`}
                      onConfirm={async () => {
                        await api(`/teams/${t.id}`, { method: "DELETE" });
                        teams.load();
                      }}
                    >
                      <button className="danger-link">Delete</button>
                    </Confirm>
                  </div>
                </div>
              ))}
            </div>
            <Modal
              title={editing?.id ? "Edit team" : "Add team"}
              open={editing !== undefined}
              onOpenChange={(v) => !v && setEditing(undefined)}
              className="team-editor-dialog"
              description={editing?.id ? "Update the team details without going through the setup wizard." : "Create a new team for the tournament."}
            >
              <form ref={wizardFormRef} className={editing?.id ? "portal-form team-wizard wizard-form team-edit-form" : "portal-form wizard-form team-wizard-shell"} onInput={() => { setWizardRevision((value) => value + 1); readStepValidity(); }} onChange={() => { setWizardRevision((value) => value + 1); readStepValidity(); }} onSubmit={save}>
                {editing?.id ? (
                  <div className="team-quick-edit">
                    <div className="team-edit-sections">
                      <section className="team-edit-section">
                        <div className="team-edit-section-heading"><h3>Team details</h3><p>Update the team identity and delegation information.</p></div>
                        <div className="team-edit-section-grid">
                          <Field label="Team name" name="name" defaultValue={editing?.name} required />
                          <Field label="Country" name="address_country" defaultValue={editing?.address_country} />
                          <Field label="Team logo (optional)" name="logo_file" type="file" children={<input name="logo_file" type="file" accept="image/*" />} />
                          <Field label="Team photo (optional)" name="team_photo_file" type="file" children={<input name="team_photo_file" type="file" accept="image/*" />} />
                          <Field label="Team color (HEX)" name="color_hex" defaultValue={editing?.color || "#ec4899"} required children={<div className="hex-color-control"><input name="color_hex" defaultValue={editing?.color || "#ec4899"} required /><input data-team-color-picker type="color" defaultValue={editing?.color || "#ec4899"} aria-label="Choose team color" onChange={(event) => { const input = event.target.parentElement?.querySelector<HTMLInputElement>('input[name="color_hex"]'); if (input) { input.value = event.target.value; input.dispatchEvent(new Event("input", { bubbles: true })); } }} /></div>} />
                          <Field label="Expected delegation size (maximum 16)" name="expected_delegation_size" type="number" min={1} max={16} defaultValue={editing?.expected_delegation_size || ""} required />
                        </div>
                      </section>
                      <section className="team-edit-section">
                        <div className="team-edit-section-heading"><h3>Contact details</h3><p>Keep the primary team contact information up to date.</p></div>
                        <div className="team-edit-section-grid">
                          <Field label="Contact full name" name="contact_person" defaultValue={editing?.contact_person} required />
                          <Field label="Contact email address" name="contact_email" type="email" defaultValue={editing?.contact_email} required />
                          
                          <div className="team-info-section">
                            <div className="team-info-section-heading"><h4>Tournament Contact</h4><p>The person we can contact regarding your team during the tournament. Due by 1 April 2027.</p></div>
                            <div className="team-info-section-grid">
                              <Field label="Tournament contact name" name="emergency_contact_name" defaultValue={editing?.emergency_contact_name || ""} />
                              <PhoneField label="Tournament contact phone number" name="emergency_contact_phone_number" countryCodeName="emergency_contact_phone_country_code" defaultValue={editing?.emergency_contact_phone || ""} />
                            </div>
                          </div>
                          <Field label="Login email" name="login_email" type="email" defaultValue={editing?.login_email} required />
                        </div>
                      </section>
                      <section className="team-edit-section team-edit-billing-section">
                        <div className="team-edit-section-heading"><h3>Billing</h3><p>Choose whether this team needs an invoice and complete the billing details when required.</p></div>
                        <label className="portal-field wide checkbox-field team-edit-invoice-toggle">
                          <input type="checkbox" name="invoice_requested" value="1" checked={invoiceRequested} onChange={(event) => setInvoiceRequested(event.target.checked)} />
                          <span>I would like to receive an invoice during payment for administration.</span>
                        </label>
                        {invoiceRequested && (
                          <div className="team-invoice-fields team-quick-invoice-fields">
                            <div className="team-invoice-row"><Field label="Billing name / organisation" name="billing_name" defaultValue={editing?.billing_name} /><Field label="VAT / company number" name="vat_number" defaultValue={editing?.vat_number} /></div>
                            <div className="team-invoice-row"><Field label="Street and house number" name="billing_address" defaultValue={editing?.billing_address} /><Field label="Postal code" name="billing_postal_code" defaultValue={editing?.billing_postal_code} /></div>
                            <div className="team-invoice-row"><Field label="City" name="billing_city" defaultValue={editing?.billing_city} /><Field label="Country" name="billing_country" defaultValue={editing?.billing_country} /></div>
                          </div>
                        )}
                      </section>
                    </div>
                    <div className="wizard-footer team-quick-edit-footer">
                      <FormButtons busy={busy} onCancel={() => setEditing(undefined)} />
                    </div>
                  </div>
                ) : (
                  <>
                <div className="wizard-topbar wizard-progress-bar" aria-label="Team creation progress">
                  {["Team name","Country","Team logo","Contact details","Delegation","Invoice","Login details","Review"].map((label, index) => (
                    <button type="button" key={label} disabled={index + 1 > teamStep + 1 || (index + 1 === teamStep + 1 && !stepValid)} className={teamStep === index + 1 ? "active" : teamStep > index + 1 ? "complete" : ""} onClick={() => { if (index + 1 <= teamStep + 1 && (index + 1 <= teamStep || stepValid)) setTeamStep(index + 1); }}>
                      <span>{index + 1}</span>{label}
                    </button>
                  ))}
                </div>
                <div className="wizard-content">
                  <div className="wizard-content-inner">
                  <div className="wizard-question">
                    <div className="wizard-question-icon"><UserRoundCog /></div>
                    <h3>{teamStep === 1 ? "What is the team name?" : teamStep === 2 ? "Where is the team from?" : teamStep === 3 ? "Add the team logo" : teamStep === 4 ? "Who is the contact person?" : teamStep === 5 ? "How large is the delegation?" : teamStep === 6 ? "Does the team need an invoice?" : teamStep === 7 ? "Create the team login" : "Review and create the team"}</h3>
                    <p>Enter the information for this team.</p>
                  </div>
                  <div hidden={teamStep !== 1}><Field label="Team name" name="name" defaultValue={editing?.name} required /></div>
                  <div hidden={teamStep !== 2}><TeamCountryField defaultValue={editing?.address_country || ""} /></div>
                  <div hidden={teamStep !== 3} className="team-identity-step">
                    <Field label="Team logo" name="logo_file" type="file" required={!editing?.logo} children={<input name="logo_file" type="file" accept="image/*" required={!editing?.logo} />} />
                    <p className="wizard-help">Maximum upload size: 10 MB. Recommended file: PNG with a transparent background.</p>
                  </div>
                  <div hidden={teamStep !== 4} className="team-contact-details-step">
                    <Field label="Contact full name" name="contact_person" defaultValue={editing?.contact_person} required />
                    <Field label="Contact email address" name="contact_email" type="email" defaultValue={editing?.contact_email} required />
                    
                  </div>
                  <div hidden={teamStep !== 5}><Field label="Expected delegation size (maximum 16)" name="expected_delegation_size" type="number" min={1} max={16} defaultValue={editing?.expected_delegation_size || ""} required onChange={(event) => setDelegationSize(Math.min(16, Math.max(0, Number(event.target.value || 0))))} /><p className="wizard-help">Initial rooms required: {delegationSize ? Math.ceil(delegationSize / 2) : "—"}. Room numbers remain empty until the hotel meeting.</p></div>
                  <div hidden={teamStep !== 6} className="team-invoice-options-step">
                    <label className="portal-field wide checkbox-field"><input type="checkbox" name="invoice_requested" value="1" checked={invoiceRequested} onChange={(event) => { setInvoiceRequested(event.target.checked); setWizardRevision((value) => value + 1); }} /><span>I would like to receive an invoice during payment for administration.</span></label>
                    {invoiceRequested && <div className="team-invoice-fields">
                      <div className="team-invoice-row"><Field label="Billing name / organisation" name="billing_name" defaultValue={editing?.billing_name} required /><Field label="VAT / company number" name="vat_number" defaultValue={editing?.vat_number} /></div>
                      <div className="team-invoice-row"><Field label="Street and house number" name="billing_address" defaultValue={editing?.billing_address} required /><Field label="Postal code" name="billing_postal_code" defaultValue={editing?.billing_postal_code} required /></div>
                      <div className="team-invoice-row"><Field label="City" name="billing_city" defaultValue={editing?.billing_city} required /><Field label="Country" name="billing_country" defaultValue={editing?.billing_country} required /></div>
                    </div>}
                  </div>
                  <div hidden={teamStep !== 7} className="team-login-details-step">
                    <Field label="Login email" name="login_email" type="email" defaultValue={editing?.login_email} required={!editing?.id} />
                    <Field label="Temporary password" name="login_password" type="password" minLength={8} required={!editing?.id} />
                  </div>
                  <div hidden={teamStep !== 8} className="team-wizard-review"><h4>Review and create</h4><p>Review the information before saving this team.</p></div>
                  </div>
                </div>
                <div className="wizard-footer">
                  <div className="wizard-footer-row">
                    <div className="wizard-footer-back">
                      {teamStep > 1 && <button type="button" className="btn" onClick={() => setTeamStep((step) => step - 1)}>Back</button>}
                    </div>
                    <div className="wizard-footer-next">
                      {teamStep < 8 ? <button type="button" className="btn primary" disabled={!stepValid} onClick={() => setTeamStep((step) => step + 1)}>Next <span aria-hidden="true">→</span></button> : <FormButtons busy={busy} onCancel={() => setEditing(undefined)} />}
                    </div>
                  </div>
                </div>
                  </>
                )}
              </form>
            </Modal>
          </section>
        </TabsContent>
      </Tabs>
    </>
  );
}

function ResourcePanel({ refresh }: { refresh: number }) {
  const links = useData("/links", refresh),
    resources = links.data.filter(
      (l: Row) => !["Sponsor", "Media"].includes(l.category),
    ),
    [editing, setEditing] = useState<Row | null | undefined>(undefined),
    [busy, setBusy] = useState(false);
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    const b: any = Object.fromEntries(new FormData(e.currentTarget)),
      file = b.file;
    try {
      if (file instanceof File && file.size)
        b.url = (await uploadFile(file)).url;
      else if (editing?.url) b.url = editing.url;
      else throw new Error("Choose a document or image");
      delete b.file;
      b.active = 1;
      b.sort_order = Number(editing?.sort_order || 0);
      editing?.id
        ? await api(`/links/${editing.id}`, {
            method: "PUT",
            body: JSON.stringify(b),
          })
        : await api("/links", { method: "POST", body: JSON.stringify(b) });
      toast.success("Resource saved");
      setEditing(undefined);
      links.load();
    } catch (err: unknown) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel">
      <div className="panelhead">
        <h3>Documents and resources</h3>
        <button className="btn primary" onClick={() => setEditing(null)}>
          <Plus /> Upload resource
        </button>
      </div>
      {resources.map((l: Row) => (
        <div className="portal-row link-row" key={l.id}>
          <FileText />
          <span>
            <b>{l.title}</b>
            <small>{l.description || l.category}</small>
          </span>
          <Badge>{l.category || "Document"}</Badge>
          <div className="row-actions">
            <a href={l.url} target="_blank">
              Open
            </a>
            <a href={l.url} download>
              Download
            </a>
            <button onClick={() => setEditing(l)}>Edit</button>
            <Confirm
              title="Delete resource"
              text={`Delete ${l.title}?`}
              onConfirm={async () => {
                await api(`/links/${l.id}`, { method: "DELETE" });
                links.load();
              }}
            >
              <button className="danger-link">Delete</button>
            </Confirm>
          </div>
        </div>
      ))}
      <Modal
        title={editing?.id ? "Edit resource" : "Upload resource"}
        open={editing !== undefined}
        onOpenChange={(v) => !v && setEditing(undefined)}
      >
        <form className="portal-form" onSubmit={save}>
          <Field
            label="Title"
            name="title"
            defaultValue={editing?.title}
            required
          />
          <Field
            label="Category"
            name="category"
            defaultValue={editing?.category || "Document"}
            required
          />
          <Field label="File" name="file" type="file" required={!editing?.id} />
          <Field
            label="Description"
            name="description"
            defaultValue={editing?.description}
          />
          <FormButtons busy={busy} onCancel={() => setEditing(undefined)} />
        </form>
      </Modal>
    </section>
  );
}

function UsersPanel({ refresh }: { refresh: number }) {
  const users = useData("/users", refresh),
    teams = useData("/teams", refresh),
    [editing, setEditing] = useState<Row | null | undefined>(undefined),
    [details, setDetails] = useState<Row | null>(null),
    [group, setGroup] = useState<UserManagementGroup>("teams");

  function groupForRole(role: unknown): UserManagementGroup {
    const normalized = String(role || "").toUpperCase();
    if (normalized === "ADMIN" || normalized === "SCOREBOARD") return "admin";
    if (normalized === "REFEREE") return "referees";
    return "teams";
  }

  const visibleUsers = users.data.filter(
      (user: Row) => groupForRole(user.role) === group,
    ),
    groupCounts = {
      admin: users.data.filter((user: Row) =>
        ["ADMIN", "SCOREBOARD"].includes(String(user.role).toUpperCase()),
      ).length,
      referees: users.data.filter(
        (user: Row) => String(user.role).toUpperCase() === "REFEREE",
      ).length,
      teams: users.data.filter(
        (user: Row) => String(user.role).toUpperCase() === "TEAM",
      ).length,
    },
    groupTitle =
      group === "admin"
        ? "Admin & scoreboard"
        : group === "referees"
          ? "Referees"
          : "Teams",
    groupDescription =
      group === "admin"
        ? "Administrator accounts and scoreboard-only accounts."
        : group === "referees"
          ? "Accounts used by tournament referees."
          : "Team portal accounts connected to participating teams.",
    addRole =
      group === "admin"
        ? "SCOREBOARD"
        : group === "referees"
          ? "REFEREE"
          : "TEAM",
    addLabel =
      group === "admin"
        ? "Add scoreboard user"
        : group === "referees"
          ? "Add referee"
          : "Add team user",
    emptyLabel =
      group === "admin"
        ? "No admin or scoreboard accounts yet"
        : group === "referees"
          ? "No referee accounts yet"
          : "No team accounts yet";

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const b: any = Object.fromEntries(new FormData(e.currentTarget));
    if (!editing?.id && b.password !== b.confirm_password) {
      toast.error("Passwords do not match");
      return;
    }
    delete b.confirm_password;
    b.active = Number(b.active);
    const photoFile = b.photo_file;
    delete b.photo_file;
    if (!b.password) delete b.password;
    try {
      if (photoFile instanceof File && photoFile.size)
        b.photo = (await uploadFile(photoFile)).url;
      else if (editing?.photo) b.photo = editing.photo;
      editing?.id
        ? await api(`/users/${editing.id}`, {
            method: "PUT",
            body: JSON.stringify(b),
          })
        : await api("/users", { method: "POST", body: JSON.stringify(b) });
      toast.success("User saved");
      setGroup(groupForRole(b.role));
      setEditing(undefined);
      users.load();
    } catch (e: unknown) {
      toast.error(errorMessage(e));
    }
  }
  return (
    <section className="panel">
      <div className="panelhead">
        <h3>User management</h3>
      </div>
      <div className="user-management">
        <div
          className="user-management-tabs"
          role="group"
          aria-label="User groups"
        >
          <button
            type="button"
            aria-pressed={group === "admin"}
            className={group === "admin" ? "active" : ""}
            onClick={() => setGroup("admin")}
          >
            <span>Admin &amp; scoreboard</span>
            <b>{groupCounts.admin}</b>
          </button>
          <button
            type="button"
            aria-pressed={group === "referees"}
            className={group === "referees" ? "active" : ""}
            onClick={() => setGroup("referees")}
          >
            <span>Referees</span>
            <b>{groupCounts.referees}</b>
          </button>
          <button
            type="button"
            aria-pressed={group === "teams"}
            className={group === "teams" ? "active" : ""}
            onClick={() => setGroup("teams")}
          >
            <span>Teams</span>
            <b>{groupCounts.teams}</b>
          </button>
        </div>
        <div
          className="user-management-section"
          role="region"
          aria-labelledby="user-management-heading"
        >
          <div className="user-management-heading">
            <div>
              <h4 id="user-management-heading">{groupTitle}</h4>
              <small>{groupDescription}</small>
            </div>
            <div className="row-actions">
              <button
                className="btn"
                type="button"
                onClick={() => setEditing({ role: addRole } as Row)}
              >
                <Plus /> {addLabel}
              </button>
              {group === "admin" && (
                <button
                  className="btn primary"
                  type="button"
                  onClick={() => setEditing({ role: "ADMIN" } as Row)}
                >
                  <Plus /> Add admin
                </button>
              )}
            </div>
          </div>
          {visibleUsers.length ? (
            visibleUsers.map((u: Row) => (
              <div
                className="portal-row user-row"
                key={u.id}
                onClick={() => setDetails(u)}
                role="button"
                tabIndex={0}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ")
                    setDetails(u);
                }}
              >
                <span className="member-avatar">
                  {u.name
                    .split(" ")
                    .map((x: string) => x[0])
                    .join("")
                    .slice(0, 2)}
                </span>
                <span>
                  <b>{u.name}</b>
                  <small>{u.email}</small>
                  {u.team_name && (
                    <small className="user-team-name">
                      Team: {u.team_name}
                    </small>
                  )}
                </span>
                <Badge>{u.role}</Badge>
                <Badge>{u.active ? "Active" : "Inactive"}</Badge>
                <div className="row-actions">
                  <button
                    onClick={(event) => {
                      event.stopPropagation();
                      setEditing(u);
                    }}
                  >
                    Edit
                  </button>
                  <Confirm
                    title="Delete user"
                    text={`Delete ${u.name}?`}
                    onConfirm={async () => {
                      await api(`/users/${u.id}`, { method: "DELETE" });
                      setDetails(null);
                      setEditing(undefined);
                      users.load();
                    }}
                  >
                    <button className="danger-link">Delete</button>
                  </Confirm>
                </div>
              </div>
            ))
          ) : (
            <div className="user-management-empty">
              <b>{emptyLabel}</b>
              <span>{groupDescription}</span>
            </div>
          )}
        </div>
      </div>
      <Modal
        title={
          editing?.id
            ? "Edit user"
            : editing?.role === "ADMIN"
              ? "Add admin account"
              : editing?.role === "SCOREBOARD"
                ? "Add scoreboard account"
                : editing?.role === "REFEREE"
                  ? "Add referee account"
                  : "Add team account"
        }
        open={editing !== undefined}
        onOpenChange={(v) => !v && setEditing(undefined)}
      >
        <form className="portal-form" onSubmit={save}>
          <Field
            label="Name"
            name="name"
            defaultValue={editing?.name}
            required
          />
          <Field
            label="Email"
            name="email"
            type="email"
            defaultValue={editing?.email}
            required
          />
          <Field
            label={editing?.id ? "New password (optional)" : "Password"}
            name="password"
            type="password"
            minLength={8}
            required={!editing?.id}
          />
          {!editing?.id && (
            <Field
              label="Confirm password"
              name="confirm_password"
              type="password"
              minLength={8}
              required
            />
          )}
          <Field
            label="Role"
            name="role"
            children={
              <select name="role" defaultValue={editing?.role || "TEAM"}>
                <option>ADMIN</option>
                <option>TEAM</option>
                <option>REFEREE</option>
                <option>SCOREBOARD</option>
              </select>
            }
          />
          <Field
            label="Country"
            name="country"
            defaultValue={editing?.country}
          />
          <Field label="Profile photo" name="photo_file" type="file" />
          <Field
            label="Team (for team users)"
            name="team_id"
            children={
              <select name="team_id" defaultValue={editing?.team_id || ""}>
                <option value="">No team</option>
                {teams.data.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            }
          />
          <Field
            label="Status"
            name="active"
            children={
              <select name="active" defaultValue={editing?.active ?? 1}>
                <option value="1">Active</option>
                <option value="0">Inactive</option>
              </select>
            }
          />
          <FormButtons busy={false} onCancel={() => setEditing(undefined)} />
        </form>
      </Modal>
      {details && <Modal title={`${details.name} · User details`} open={Boolean(details)} onOpenChange={(open) => !open && setDetails(null)}>
        <div className="contact-details">
          <p><strong>Name</strong><span>{details.name}</span></p>
          <p><strong>Email</strong><span>{details.email ? <a href={`mailto:${details.email}`}>{details.email}</a> : "—"}</span></p>
          <p><strong>Phone</strong><span>{details.phone || details.team_phone ? <a href={`tel:${details.phone || details.team_phone}`}>{details.phone || details.team_phone}{(details.whatsapp || details.team_whatsapp) === (details.phone || details.team_phone) ? " (also WhatsApp)" : ""}</a> : "—"}</span></p>
          {(details.whatsapp || details.team_whatsapp) && (details.whatsapp || details.team_whatsapp) !== (details.phone || details.team_phone) && <p><strong>WhatsApp</strong><span><a href={`https://wa.me/${String(details.whatsapp || details.team_whatsapp).replace(/[^\\d+]/g, "").replace(/^\\+/, "")}`} target="_blank" rel="noreferrer">{details.whatsapp || details.team_whatsapp}</a></span></p>}
          <p><strong>Role</strong><span>{details.role}</span></p>
          <p><strong>Connected team</strong><span>{details.team_name || "No team"}</span></p>
          <p><strong>Country</strong><span>{details.country || "—"}</span></p>
          <p><strong>Status</strong><span>{details.active ? "Active" : "Inactive"}</span></p>
        </div>
      </Modal>}
    </section>
  );
}

function ScoreboardControl({ refresh }: { refresh: number }) {
  const teams = useData("/teams", refresh),
    tournaments = useData("/tournaments", refresh),
    [matches, setMatches] = useState<Row[]>([]),
    [selected, setSelected] = useState(""),
    [settingsOpen, setSettingsOpen] = useState(false),
    [modeBusy, setModeBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      const rows = await api("/matches");
      const ordered = [...rows].sort(sortMatches);
      setMatches(ordered);
      setSelected(
        (current) =>
          current ||
          ordered.find((m: Row) => m.status === "live")?.id ||
          ordered[0]?.id ||
          "",
      );
    } catch (error: unknown) {
      toast.error(errorMessage(error));
    }
  }, []);
  useEffect(() => {
    load();
    const timer = setInterval(load, 1000);
    return () => clearInterval(timer);
  }, [load, refresh]);
  const match = matches.find((item) => item.id === selected),
    settings = tournaments.data.find((item: Row) => item.active) || {};
  async function setMode(mode: string) {
    if (!match) return;
    setModeBusy(true);
    setMatches((current) =>
      current.map((item) =>
        item.id === match.id ? { ...item, scoreboard_mode: mode } : item,
      ),
    );
    try {
      await api("/scoreboard-mode", {
        method: "POST",
        body: JSON.stringify({ match_id: match.id, mode }),
      });
      toast.success(
        mode === "scoreboard"
          ? "Scoreboard shown"
          : mode === "sponsors"
            ? "Sponsor screen shown"
            : "TV screen blacked out",
      );
      await load();
    } catch (error: unknown) {
      toast.error(errorMessage(error));
      await load();
    } finally {
      setModeBusy(false);
    }
  }
  async function saveSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values: any = Object.fromEntries(new FormData(event.currentTarget));
    values.scoreboard_show_sponsors = Boolean(values.scoreboard_show_sponsors);
    await api("/scoreboard-settings", {
      method: "POST",
      body: JSON.stringify(values),
    });
    toast.success("Scoreboard settings saved");
    setSettingsOpen(false);
    tournaments.load();
  }
  return (
    <div className="scoreboard-control-page">
      <section className="panel scoreboard-selector">
        <div>
          <h3>Scoreboard control</h3>
          <small>
            Select a match and open the clean fullscreen view on the TV.
          </small>
        </div>
        <select
          aria-label="Select match"
          value={selected}
          onChange={(event) => setSelected(event.target.value)}
        >
          {[...matches].sort(sortMatches).map((item) => (
            <option key={item.id} value={item.id}>
              {item.match_date ? `${fmtDate(item.match_date)} · ` : ""}
              {item.start_time || "TBD"} ·{" "}
              {teamName(teams.data, item.home_team_id)} vs{" "}
              {teamName(teams.data, item.away_team_id)}
            </option>
          ))}
        </select>
        <a
          className="btn primary"
          href={`/scoreboard/display?match=${encodeURIComponent(selected)}`}
          target="_blank"
          rel="noreferrer"
        >
          <Monitor /> Open TV view
        </a>
      </section>
      {match && (
        <section className="panel scoreboard-screen-controls">
          <div>
            <b>TV screen</b>
            <small>
              The pink option is currently visible on the connected screen.
            </small>
          </div>
          <div
            className="scoreboard-mode-group"
            role="group"
            aria-label="TV screen mode"
          >
            <button
              disabled={modeBusy}
              className={match.scoreboard_mode === "scoreboard" ? "active" : ""}
              aria-pressed={match.scoreboard_mode === "scoreboard"}
              onClick={() => setMode("scoreboard")}
            >
              Scoreboard
            </button>
            <button
              disabled={modeBusy}
              className={match.scoreboard_mode === "sponsors" ? "active" : ""}
              aria-pressed={match.scoreboard_mode === "sponsors"}
              onClick={() => setMode("sponsors")}
            >
              Sponsors
            </button>
            <button
              disabled={modeBusy}
              className={match.scoreboard_mode === "black" ? "active" : ""}
              aria-pressed={match.scoreboard_mode === "black"}
              onClick={() => setMode("black")}
            >
              Black screen
            </button>
          </div>
          <button
            className="scoreboard-settings-button"
            onClick={() => setSettingsOpen(true)}
          >
            Display settings
          </button>
        </section>
      )}
      {match ? (
        <MatchCard
          match={match}
          teams={teams.data}
          editable
          showScoreboardControls
          onChanged={load}
          durationMinutes={Number(settings.match_duration_minutes || 30)}
          halftimeMinutes={Number(settings.halftime_duration_minutes || 5)}
        />
      ) : (
        <Empty text="No match available" />
      )}
      <Modal
        title="Scoreboard settings"
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
      >
        <form className="portal-form" onSubmit={saveSettings}>
          <Field
            label="Minutes per half"
            name="match_duration_minutes"
            type="number"
            defaultValue={settings.match_duration_minutes || 15}
            required
          />
          <Field
            label="Half-time duration (minutes)"
            name="halftime_duration_minutes"
            type="number"
            defaultValue={settings.halftime_duration_minutes || 5}
            required
          />
          <Field
            label="Background colour"
            name="scoreboard_background"
            type="color"
            defaultValue={settings.scoreboard_background || "#100d12"}
          />
          <Field
            label="Accent colour"
            name="scoreboard_accent"
            type="color"
            defaultValue={settings.scoreboard_accent || "#f72585"}
          />
          <Field
            label="Team logo size (%)"
            name="scoreboard_logo_scale"
            type="number"
            defaultValue={settings.scoreboard_logo_scale || 100}
          />
          <label className="portal-field wide scoreboard-check">
            <input
              type="checkbox"
              name="scoreboard_show_sponsors"
              defaultChecked={settings.scoreboard_show_sponsors !== 0}
            />{" "}
            Show sponsors before the match and during half-time
          </label>
          <FormButtons busy={false} onCancel={() => setSettingsOpen(false)} />
        </form>
      </Modal>
    </div>
  );
}

function SettingsPanel({ reload }: { reload: () => void }) {
  const [error, setError] = useState("");
  async function password(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError("");
    const b = Object.fromEntries(new FormData(e.currentTarget));
    try {
      await api("/auth/change-password", {
        method: "POST",
        body: JSON.stringify(b),
      });
      toast.success("Password changed");
      e.currentTarget.reset();
    } catch (err: unknown) {
      setError(errorMessage(err));
    }
  }
  return (
    <>
      <section className="panel reset-tournament-panel">
        <div className="setting">
          <h3>Reset tournament data</h3>
          <p>
            Restore the eight teams, ten matches, delegations, payments and
            rooms. Current changes will be removed.
          </p>
          <Confirm
            title="Reset all tournament data?"
            text="This permanently replaces the current tournament data with the original seed. Your admin login values will be preserved."
            passwordInput
            onConfirm={async (password) => {
              await api("/seed", {
                method: "POST",
                body: JSON.stringify({ force: true, password }),
              });
              toast.success("Tournament reset and re-seeded");
              reload();
            }}
          >
            <button className="btn danger">Reset & re-seed</button>
          </Confirm>
        </div>
      </section>
      <section className="panel password-panel">
        <div className="panelhead">
          <h3>Change password</h3>
        </div>
        <form className="portal-form" onSubmit={password}>
          <Field
            label="Current password"
            name="currentPassword"
            type="password"
            required
          />
          <Field
            label="New password"
            name="newPassword"
            type="password"
            required
          />
          <div className="form-actions">
            <button className="btn primary">Update password</button>
          </div>
          {error && <p className="formerror">{error}</p>}
        </form>
      </section>
    </>
  );
}

function ChatPanel({ refresh }: { refresh: number }) {
  const messages = useData("/messages?limit=120", refresh, true), recipients = useData("/message-recipients", refresh);
  const me = JSON.parse(localStorage.getItem("phb_user") || "{}");
  const [selected, setSelected] = useState(""), [search, setSearch] = useState(""), [busy, setBusy] = useState(false), [mobileChat, setMobileChat] = useState(false), [announcementMode, setAnnouncementMode] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, string>>({}), [replyTo, setReplyTo] = useState<Row | null>(null), [messageMenu, setMessageMenu] = useState<string | null>(null), [menuPosition, setMenuPosition] = useState<{top:number;left:number}|null>(null), [highlightedMessage, setHighlightedMessage] = useState<string | null>(null), [reactionMenu, setReactionMenu] = useState<string | null>(null), [reactions, setReactions] = useState<Record<string, string[]>>({}), [editingMessage, setEditingMessage] = useState<Row | null>(null), [editText, setEditText] = useState(""), [emojiOpen, setEmojiOpen] = useState(false), [newOpen, setNewOpen] = useState(false), [actionsOpen, setActionsOpen] = useState(false), [attachment, setAttachment] = useState<File | null>(null);
  const historyRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null), attachmentRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const closePopovers = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("[data-popover-trigger],.chat-portal-menu,.chat-hover-actions,.chat-actions-wrap,.chat-composer,.chat-new-wrap,.confirm-dialog,[role=\"dialog\"]")) return;
      setMessageMenu(null); setReactionMenu(null); setActionsOpen(false); setNewOpen(false); setEmojiOpen(false); setMenuPosition(null);
    };
    document.addEventListener("pointerdown", closePopovers);
    return () => document.removeEventListener("pointerdown", closePopovers);
  }, []);
  const all = (messages.data as Row[]) || [];
  const conversationRecipients = recipients.data.filter((r: Row) => all.some((m: Row) => m.sender_user_id === r.id || m.recipient_user_id === r.id));
  const person = recipients.data.find((r: Row) => r.id === selected);
  const displayPerson = announcementMode ? { name: "Announcement to everyone", role: "ALL TEAMS AND REFEREES" } : person;
  useEffect(() => { if (!selected && !announcementMode && conversationRecipients[0]?.id) setSelected(conversationRecipients[0].id); }, [conversationRecipients, selected, announcementMode]);
  const filtered = conversationRecipients.filter((r: Row) => String(r.name || "").toLowerCase().includes(search.toLowerCase()));
  const thread = all.filter((m: Row) => (m.sender_user_id === me.id && m.recipient_user_id === selected) || (m.sender_user_id === selected && m.recipient_user_id === me.id)).sort((a: Row,b: Row)=>String(a.created_at).localeCompare(String(b.created_at)));
  const unreadFor = (id: string) => all.filter((m: Row)=>m.sender_user_id===id && m.recipient_user_id===me.id && !m.read_at).length;
  const conversationTime = (value?: string) => value ? new Date(value).toLocaleTimeString("en-BE", { hour: "2-digit", minute: "2-digit" }) : "";
  useEffect(() => { if (!selected) return; all.filter((m: Row)=>m.sender_user_id===selected&&m.recipient_user_id===me.id&&!m.read_at).forEach((m: Row)=>void api(`/messages/${m.id}`,{method:"PUT",body:JSON.stringify({read:true})})); }, [selected, all.map((m: Row)=>`${m.id}:${m.read_at||""}`).join("|")]);
  async function send(e: FormEvent<HTMLFormElement>) { e.preventDefault(); if ((!selected && !announcementMode) || busy) return; const form=e.currentTarget, text=String(new FormData(form).get("body")||"").trim(); if(!text && !attachment)return; setBusy(true); try { let body=text; const reply_to_message_id=replyTo?.id||null; if(attachment){const uploaded=await uploadFile(attachment); body=`${body}${body?"\n\n":""}📎 ${uploaded.name}\n${uploaded.url}`;} const targets=announcementMode?recipients.data.map((r:Row)=>r.id):[selected]; await Promise.all(targets.map((recipient_user_id:string)=>api("/messages",{method:"POST",body:JSON.stringify({recipient_user_id,subject:announcementMode?"Announcement":"Chat message",body,reply_to_message_id:announcementMode?null:reply_to_message_id})}))); form.reset(); setAttachment(null); if(attachmentRef.current)attachmentRef.current.value=""; setDrafts(d=>({...d,[announcementMode?"announcement":selected]:""})); setReplyTo(null); await messages.load(); requestAnimationFrame(()=>{const el=historyRef.current;if(el)el.scrollTop=el.scrollHeight;}); } catch(err){toast.error(errorMessage(err));} finally{setBusy(false);} }
  async function removeConversation(){if(!selected)return;await api(`/messages/conversation/${selected}`,{method:"DELETE"});setSelected("");setMobileChat(false);await messages.load();}
  async function saveEdit(){if(!editingMessage||!editText.trim())return;setBusy(true);try{await api(`/messages/${editingMessage.id}`,{method:"PUT",body:JSON.stringify({body:editText.trim()})});setEditingMessage(null);setEditText("");await messages.load();}catch(err){toast.error(errorMessage(err));}finally{setBusy(false);}}
  async function deleteMessage(message:Row){setBusy(true);try{await api(`/messages/${message.id}`,{method:"DELETE"});await messages.load();}catch(err){toast.error(errorMessage(err));}finally{setBusy(false);}}
  const avatar=(name:string)=>name.split(" ").map((x:string)=>x[0]).join("").slice(0,2).toUpperCase();
  return <section className={`panel chat-panel ${mobileChat?"chat-mobile-active":""}`}>
    <div className="panelhead"><div><h3>Messages</h3><small>Private conversations with the tournament organisation</small></div><div className="chat-new-wrap"><button className="btn primary chat-new" onClick={()=>setNewOpen(v=>!v)}><Plus/> New message</button>{newOpen&&createPortal(<div className="chat-new-picker chat-portal-menu" role="menu" style={{position:"fixed",top:76,right:28,zIndex:10000}}><b>Start a conversation</b><button className="chat-announcement-option" onClick={()=>{setAnnouncementMode(true);setSelected("");setMobileChat(true);setNewOpen(false);}}>Announcement to everyone</button>{recipients.data.map((r:Row)=><button key={r.id} onClick={()=>{setAnnouncementMode(false);setSelected(r.id);setMobileChat(true);setNewOpen(false);}}>{r.name}</button>)}</div>,document.body)}</div></div>
    <div className="chat-layout">
      <aside className="chat-contacts"><div className="chat-sidebar-head"><b>Conversations</b><span>{all.filter((m:Row)=>m.recipient_user_id===me.id&&!m.read_at).length||""}</span></div><label className="chat-search"><Search/><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search conversations..." aria-label="Search conversations"/></label>{filtered.map((r:Row)=>{const unread=unreadFor(r.id), last=all.find((m:Row)=>m.sender_user_id===r.id||m.recipient_user_id===r.id);return <button key={r.id} className={selected===r.id?"active":""} onClick={()=>{setSelected(r.id);setMobileChat(true);}}><span className="member-avatar member-avatar-icon" aria-hidden="true"><Users size={17}/></span><span className="chat-contact-copy"><b>{r.name}</b><small className="chat-contact-role">{r.role}</small><small className="chat-contact-preview">{last?.body||"No messages yet"}</small></span><time className="chat-contact-time">{conversationTime(last?.created_at)}</time>{unread>0&&<em>{unread}</em>}</button>})}</aside>
      <div className="chat-thread">{displayPerson?<><header><button className="chat-mobile-back" onClick={()=>setMobileChat(false)} aria-label="Back to conversations"><ArrowLeft/></button><span className="member-avatar">{avatar(displayPerson.name||"?")}</span><span className="chat-person"><b>{displayPerson.name}</b><small>{displayPerson.role}</small></span><button className="chat-head-action" aria-label="Search conversation"><Search/></button><div className="chat-actions-wrap"><button className="chat-head-action" aria-label="Conversation actions" aria-expanded={actionsOpen} onClick={(e)=>{setActionsOpen(v=>!v);const r=e.currentTarget.getBoundingClientRect();setMenuPosition({top:Math.min(window.innerHeight-160,Math.max(12,r.bottom+8)),left:Math.min(window.innerWidth-230,Math.max(12,r.right-220))});}}><MoreVertical/></button>{actionsOpen&&menuPosition&&createPortal(<div className="chat-actions-menu chat-portal-menu" role="menu" style={{position:"fixed",top:menuPosition.top,left:menuPosition.left,zIndex:10000}}><button type="button" onClick={()=>{setActionsOpen(false);messages.load();}}>Refresh conversation</button><Confirm title="Delete conversation" text="Remove this conversation from your inbox?" onConfirm={()=>{setActionsOpen(false);return removeConversation();}}><button type="button" className="danger-action">Delete conversation</button></Confirm></div>,document.body)}</div><Confirm title="Delete conversation" text="Remove this conversation from your inbox?" onConfirm={removeConversation}><button className="chat-delete" aria-label="Delete conversation"><Trash2/></button></Confirm></header><div className="chat-history" ref={historyRef}>{thread.length?thread.map((m:Row)=><div key={m.id} data-message-id={m.id} className={`chat-message-row ${m.sender_user_id===me.id?"mine":"theirs"} ${highlightedMessage===m.id?"chat-message-highlight":""}`}><div className="chat-bubble-wrap">{m.reply_to_message_id&&<button type="button" className="chat-quoted-reply" onClick={()=>{const target=document.querySelector(`[data-message-id="${m.reply_to_message_id}"]`); if(target){target.scrollIntoView({behavior:"smooth",block:"center"});setHighlightedMessage(m.reply_to_message_id);window.setTimeout(()=>setHighlightedMessage(null),1400);}}}>
    <span className="chat-quoted-label"><Reply size={12}/>{m.sender_user_id===me.id?"You replied to":"Replying to"} {m.reply_sender_name||"this message"}</span>
    <span className="chat-quoted-preview">{m.reply_body?String(m.reply_body).slice(0,160):"Original message deleted"}</span>
  </button>}<div className={`chat-bubble ${m.sender_user_id===me.id?"mine":"theirs"}`}>{editingMessage?.id===m.id?<div className="chat-inline-editor"><textarea value={editText} onChange={e=>setEditText(e.target.value)} autoFocus/><div><button type="button" onClick={()=>{setEditingMessage(null);setEditText("");}}>Cancel</button><button type="button" className="primary" onClick={saveEdit} disabled={busy}>Save</button></div></div>:<><div className="chat-message-line">
  <div className="chat-message-text-row">
    <p>{String(m.body).split("\n").map((line:string,i:number)=><span key={i}>{line}{i<String(m.body).split("\n").length-1&&<br/>}</span>)}</p>
    <span className="chat-inline-meta"><time>{new Date(m.created_at).toLocaleTimeString("en-BE",{hour:"2-digit",minute:"2-digit"})}</time>{m.sender_user_id===me.id&&<CheckCheck size={13}/>}</span>
  </div>
</div><div className="chat-reaction-chips">{(reactions[m.id]||[]).map((emoji,i)=><button type="button" key={i} onClick={()=>setReactions(r=>({...r,[m.id]:(r[m.id]||[]).filter((_,idx)=>idx!==i)}))}>{emoji} 1</button>)}</div></>}</div>{messageMenu===m.id&&createPortal(<div className="chat-message-menu chat-portal-menu" role="menu" style={{position:"fixed",top:menuPosition?.top??120,left:menuPosition?.left??120,zIndex:10000}}><button type="button" onClick={()=>{void navigator.clipboard?.writeText(String(m.body));setMessageMenu(null);toast.success("Message copied");}}>Copy</button><button type="button" onClick={()=>{setReplyTo(m);setMessageMenu(null);}}>Reply</button>{m.sender_user_id===me.id&&<button type="button" onClick={()=>{setEditingMessage(m);setEditText(String(m.body));setMessageMenu(null);}}>Edit</button>}<Confirm title="Delete message?" text="This message will be removed from your inbox." onConfirm={()=>{setMessageMenu(null);return deleteMessage(m);}}><button type="button" className="danger-action">Delete</button></Confirm></div>,document.body)}<div className="chat-hover-actions"><button type="button" onClick={(e)=>{if(reactionMenu===m.id){setReactionMenu(null);setMenuPosition(null);}else{const r=e.currentTarget.getBoundingClientRect();setMenuPosition({top:Math.min(window.innerHeight-90,Math.max(12,r.top-54)),left:Math.min(window.innerWidth-260,Math.max(12,r.left-90))});setMessageMenu(null);setReactionMenu(m.id);}}} aria-label="Add reaction"><Smile size={15}/></button><button type="button" onClick={()=>setReplyTo(m)} aria-label="Reply"><Reply size={14}/></button><button type="button" data-popover-trigger="message-menu" onPointerDown={(e)=>e.stopPropagation()} onClick={(e)=>{e.stopPropagation();if(messageMenu===m.id){setMessageMenu(null);setMenuPosition(null);}else{const r=e.currentTarget.getBoundingClientRect();setReactionMenu(null);setMenuPosition({top:Math.min(window.innerHeight-220,Math.max(12,r.bottom+8)),left:Math.min(window.innerWidth-210,Math.max(12,r.right-190))});setMessageMenu(m.id);}}} aria-label="More actions"><MoreVertical size={14}/></button>{reactionMenu===m.id&&menuPosition&&createPortal(<div className="chat-reaction-picker chat-portal-menu" style={{position:"fixed",top:menuPosition.top,left:menuPosition.left,zIndex:10001}}>{["👍","❤️","😂","😮","😢","🎉"].map(emoji=><button type="button" key={emoji} onClick={()=>{setReactions(r=>({...r,[m.id]:[...(r[m.id]||[]),emoji]}));setReactionMenu(null);}}>{emoji}</button>)}</div>,document.body)}</div></div></div>):<div className="chat-welcome"><span className="chat-empty-icon"><Mail/></span><b>No messages yet</b><span>Start the conversation with {displayPerson.name}.</span><small>Send a message to ask a question, share information<br/>or discuss tournament details.</small></div>}</div>{!announcementMode&&replyTo&&<div className="chat-reply-preview"><Reply size={15}/><span>Replying to {replyTo.sender_name||"message"}: {String(replyTo.body).slice(0,80)}</span><button type="button" onClick={()=>setReplyTo(null)} aria-label="Cancel reply">×</button></div>}<form className="chat-reply" onSubmit={send}><input ref={attachmentRef} type="file" hidden accept="image/*,.pdf" onChange={e=>setAttachment(e.target.files?.[0]||null)}/><div className="chat-composer"><button type="button" onClick={()=>attachmentRef.current?.click()} aria-label="Attach file"><Paperclip/></button><textarea ref={composerRef} name="body" value={drafts[announcementMode?"announcement":selected]||""} onChange={e=>setDrafts(d=>({...d,[announcementMode?"announcement":selected]:e.target.value}))} onKeyDown={e=>{if(e.key==="Enter"&&!e.shiftKey){e.preventDefault();e.currentTarget.form?.requestSubmit();}}} placeholder={attachment?`Attachment: ${attachment.name}`:"Type a message..."} aria-label="Type a message"/><button type="button" onClick={()=>setEmojiOpen(v=>!v)} aria-label="Add emoji"><Smile/></button>{emojiOpen&&createPortal(<div className="chat-emoji-picker chat-portal-menu" style={{position:"fixed",bottom:92,right:110,zIndex:10001}}>{["👍","❤️","😂","👀","✅","🏑","🎉","📎"].map(emoji=><button type="button" key={emoji} onClick={()=>{const next=(drafts[announcementMode?"announcement":selected]||"")+emoji;setDrafts(d=>({...d,[selected]:next}));setEmojiOpen(false);composerRef.current?.focus();}}>{emoji}</button>)}</div>,document.body)}</div><button className="btn primary" disabled={busy}>{busy?<RefreshCw className="spin"/>:<Send/>}<span className="chat-send-label">Send</span></button></form></>:<div className="chat-welcome"><Mail/><b>Select a conversation</b><span>Choose a conversation to view your messages.</span></div>}</div>
    </div>
  </section>;
}

const contactCardArt = {
  phone: "https://3iyfxkvvovaczedh.public.blob.vercel-storage.com/ChatGPT%20Image%20Sep%2026%2C%202026%2C%2005_47_49%20PM.png",
  whatsapp: "https://3iyfxkvvovaczedh.public.blob.vercel-storage.com/ChatGPT%20Image%20Sep%2026%2C%202026%2C%2005_46_59%20PM.png",
} as const;;

function ContactsPanel({
  refresh,
  admin = false,
}: {
  refresh: number;
  admin?: boolean;
}) {
  const contacts = useData("/contacts", refresh),
    [editing, setEditing] = useState<Row | null | undefined>(undefined),
    [busy, setBusy] = useState(false),
    [sameAsPhone, setSameAsPhone] = useState(true),
    [contactMethods, setContactMethods] = useState<string[]>(["phone"]);
  const saveLock = useRef(false);
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (saveLock.current || busy) return;
    saveLock.current = true;
    setBusy(true);
    const b: any = Object.fromEntries(new FormData(e.currentTarget));
    const hasPhone = contactMethods.includes("phone");
    const hasWhatsApp = contactMethods.includes("whatsapp");
    if (!hasPhone) b.phone = "";
    if (!hasWhatsApp) b.whatsapp = null;
    b.emergency = b.emergency === "1";
    b.sort_order = Number(b.sort_order || 0);
    if (hasWhatsApp && hasPhone && sameAsPhone) b.whatsapp = b.phone || null;
    else if (hasWhatsApp) b.whatsapp = String(b.whatsapp || "").trim() || null;
    if (!b.phone && !b.whatsapp && !b.email) {
      toast.error("Select at least one contact method and provide its value");
      saveLock.current = false;
      setBusy(false);
      return;
    }
    if (hasPhone && !b.phone) {
      toast.error("Enter a phone number or deselect Phone");
      saveLock.current = false;
      setBusy(false);
      return;
    }
    if (hasWhatsApp && !sameAsPhone && !b.whatsapp) {
      toast.error("Enter a WhatsApp number or deselect WhatsApp");
      saveLock.current = false;
      setBusy(false);
      return;
    }
    try {
      editing?.id
        ? await api(`/contacts/${editing.id}`, {
            method: "PUT",
            body: JSON.stringify(b),
          })
        : await api("/contacts", { method: "POST", body: JSON.stringify(b) });
      toast.success("Contact saved");
      setEditing(undefined);
      contacts.load();
    } catch (err: unknown) {
      toast.error(errorMessage(err));
    } finally {
      saveLock.current = false;
      setBusy(false);
    }
  }
  return (
    <section className="panel contacts-panel">
      <div className="panelhead">
        <div>
          <h3>Organization contacts</h3>
          <small>Call or email the tournament organization</small>
        </div>
        {admin && (
          <button className="btn primary" onClick={() => { setSameAsPhone(true); setContactMethods(["phone"]); setEditing(null); }}>
            <Plus /> Add contact
          </button>
        )}
      </div>
      <div className="contact-grid">
        {[...contacts.data]
          .sort((a: Row, b: Row) => {
            const aWhatsAppOnly = Boolean(a.whatsapp && !a.phone && !a.email);
            const bWhatsAppOnly = Boolean(b.whatsapp && !b.phone && !b.email);
            return Number(aWhatsAppOnly) - Number(bWhatsAppOnly);
          })
          .map((c: Row) => (
          <article key={c.id} className={`${c.emergency ? "emergency" : ""}${c.whatsapp && !c.phone && !c.email ? " whatsapp-only" : ""}`}>
            <span className="contact-icon">
              {c.whatsapp && !c.phone && !c.email ? <WhatsAppIcon /> : <Phone />}
            </span>
            <div>
              <small>{c.role === "Organization" || !c.role ? "General Questions" : c.role}</small>
              <h4>{c.name}</h4>
              {c.phone && <div className="contact-detail-line"><a href={`tel:${c.phone}`}>{c.phone}</a></div>}
              {c.email && <div className="contact-detail-line"><a href={`mailto:${c.email}`}>{c.email}</a></div>}
              {c.whatsapp && <div className="contact-detail-line"><a className="whatsapp-link" href={`https://wa.me/${String(c.whatsapp).replace(/[^\\d+]/g, "").replace(/^\\+/, "")}`} target="_blank" rel="noreferrer"><WhatsAppIcon /> {c.whatsapp}</a></div>}
            </div>
            {c.emergency ? <Badge>Emergency</Badge> : null}
            {admin && (
              <div className="row-actions">
                <button onClick={() => { setSameAsPhone(Boolean(c.phone && c.whatsapp && c.phone === c.whatsapp)); setContactMethods(c.phone && c.whatsapp ? ["phone", "whatsapp"] : c.whatsapp ? ["whatsapp"] : ["phone"]); setEditing(c); }}>Edit</button>
                <Confirm
                  title="Delete contact"
                  text={`Delete ${c.name}?`}
                  onConfirm={async () => {
                    await api(`/contacts/${c.id}`, { method: "DELETE" });
                    contacts.load();
                  }}
                >
                  <button className="danger-link">Delete</button>
                </Confirm>
              </div>
            )}
          </article>
        ))}
      </div>
      {admin && (
        <Modal
          title={editing?.id ? "Edit contact" : "Add contact"}
          open={editing !== undefined}
          onOpenChange={(v) => !v && setEditing(undefined)}
        >
          <form key={editing?.id || "new-contact"} className="portal-form" noValidate onSubmit={save}>
            <Field
              label="Name"
              name="name"
              defaultValue={editing?.name}
              required
            />
            <Field
              label="Role or department"
              name="role"
              defaultValue={editing?.role}
            />
            
            <Field
              label="Email address"
              name="email"
              type="email"
              defaultValue={editing?.email}
            />
            <fieldset className="contact-method-picker">
              <legend>Contact methods</legend>
              <small>Select only the ways people should contact this person.</small>
              {[
                ["phone", "Phone"],
                ["whatsapp", "WhatsApp"],
                ["both", "Phone + WhatsApp"],
              ].map(([value, label]) => (
                <label key={value}>
                  <input
                    type="radio"
                    name="contact_method"
                    checked={
                      value === "both"
                        ? contactMethods.includes("phone") && contactMethods.includes("whatsapp")
                        : contactMethods.length === 1 && contactMethods.includes(value)
                    }
                    onChange={() =>
                      setContactMethods(
                        value === "both" ? ["phone", "whatsapp"] : [value],
                      )
                    }
                  />
                  {value !== "phone" ? <WhatsAppIcon /> : null}
                  {label}
                </label>
              ))}
            </fieldset>
            {contactMethods.includes("phone") && <Field label="Phone number" name="phone" type="tel" defaultValue={editing?.phone} required />}
            {contactMethods.includes("whatsapp") && <>
              {contactMethods.includes("phone") && <label className="portal-field whatsapp-field"><span><WhatsAppIcon /> WhatsApp</span><span className="contact-method-option"><input type="checkbox" checked={sameAsPhone} onChange={(event) => setSameAsPhone(event.target.checked)} /> This number is also used for WhatsApp.</span></label>}
              {(!contactMethods.includes("phone") || !sameAsPhone) && <label className="portal-field whatsapp-field"><span><WhatsAppIcon /> WhatsApp number</span><input name="whatsapp" type="tel" defaultValue={editing?.whatsapp} required={!contactMethods.includes("phone")} /></label>}
            </>}
            <Field
              label="Contact type"
              name="emergency"
              children={
                <select
                  name="emergency"
                  defaultValue={editing?.emergency ? "1" : "0"}
                >
                  <option value="0">General contact</option>
                  <option value="1">Emergency contact</option>
                </select>
              }
            />
            <Field
              label="Display order"
              name="sort_order"
              type="number"
              defaultValue={editing?.sort_order || 0}
            />
            <FormButtons busy={busy} onCancel={() => setEditing(undefined)} />
          </form>
        </Modal>
      )}

    </section>
  );
}

function Team({
  active,
  refresh,
  accountEmail,
  onNavigate,
  reload,
  onSetupStatusChange,
}: {
  active: string;
  refresh: number;
  accountEmail: string;
  onNavigate: (page: string) => void;
  reload: () => void;
  onSetupStatusChange: (pending: boolean, checking: boolean) => void;
}) {
  const setupStatus = useData<Row[]>("/teams", refresh);
  useEffect(() => {
    const linkedTeam = setupStatus.data[0];
    const pendingKey = teamSetupPendingKey(accountEmail);
    const localPending = Boolean(pendingKey && localStorage.getItem(pendingKey) === "true");
    const serverPending = Boolean(
      linkedTeam && Number(linkedTeam.portal_setup_completed ?? 1) === 0,
    );
    const hasRequiredDetails = hasRequiredTeamSetupDetails(linkedTeam);
    const checking = setupStatus.loading && !linkedTeam;
    const pending =
      ((serverPending || localPending) && !hasRequiredDetails) || checking;
    onSetupStatusChange(pending, checking);
    if (checking) return;
    if (!serverPending || hasRequiredDetails || active === "info") return;
    if (pendingKey) localStorage.setItem(pendingKey, "true");
    onNavigate("info");
  }, [setupStatus.data, setupStatus.loading, active, accountEmail, onNavigate, onSetupStatusChange]);
  if (setupStatus.loading && !setupStatus.data[0]) {
    return <section className="panel" role="status">Checking your team setup…</section>;
  }
  let content: React.ReactNode;
  if (active === "tournament-info") content = <TeamTournamentInfo refresh={refresh} />;
  else if (active === "messages") content = <ChatPanel refresh={refresh} />;
  else if (active === "contacts") content = <ContactsPanel refresh={refresh} />;
  else if (active === "delegation") content = <Delegation refresh={refresh} />;
  else if (active === "rooms") content = <RoomsPanelV2 refresh={refresh} />;
  else if (active === "info")
    content = <TeamInfoV2 refresh={refresh} reload={reload} accountEmail={accountEmail} />;
  else if (active === "documents") content = <Documents refresh={refresh} />;
  else if (active === "review")
    content = <TeamReview refresh={refresh} onNavigate={onNavigate} />;
  else if (active === "finance") content = <Finance refresh={refresh} />;
  else content = <TeamOverview refresh={refresh} onNavigate={onNavigate} />;
  return <div className="team-page-content">{content}</div>;
}
function TeamOnboardingProgress({
  refresh,
  teamData,
  onNavigate,
}: {
  refresh: number;
  teamData?: Row;
  onNavigate: (page: string) => void;
}) {
  const onboarding = useData<Row>("/team-onboarding", refresh);
  const data = onboarding.data || {};
  const members = teamData?.members || [];
  const hasValue = (value: unknown) => String(value || "").trim().length > 0;
  const localTeam = teamData?.team || {};
  const expectedDelegation = Number(localTeam.expected_delegation_size);
  const localSetup =
    hasValue(localTeam.name) &&
    hasValue(localTeam.address_country) &&
    hasValue(localTeam.logo) &&
    hasValue(localTeam.contact_person) &&
    hasValue(localTeam.contact_email) &&
    Number.isInteger(expectedDelegation) &&
    expectedDelegation >= 1 &&
    expectedDelegation <= 16;
  const localDelegation = Boolean(
    members.length &&
    members.every((member: Row) => {
      if (!member.name) return false;
      return (
        member.member_type !== "PLAYER" ||
        Boolean(member.player_role)
      );
    }),
  );
  const localRooms = Boolean(
    members.length && (teamData?.rooms || []).length >= members.length,
  );
  const localPreparation = Boolean(
    localRooms &&
    hasValue(localTeam.emergency_contact_name) &&
    hasValue(localTeam.emergency_contact_phone) &&
    members.length &&
    members.every((member: Row) => hasValue(member.dietary) && hasValue(member.accessibility_needs)),
  );
  const localNeedsMissing = members.some(
    (member: Row) => !hasValue(member.dietary) || !hasValue(member.accessibility_needs),
  );
  const reviewStatus = String(
    teamData?.team?.review_status || "information_incomplete",
  );
  const localReview = localSetup && localDelegation && localRooms;
  const localConfirmation = [
    "awaiting_admin",
    "approved_payment_open",
  ].includes(reviewStatus);
  const localRegistrationReview = reviewStatus === "approved_payment_open";
  const fallbackStages = [
    {
      key: "setup",
      label: "Team setup",      done: localSetup,
      state: localSetup ? "completed" : "current",
    },
    {
      key: "delegation",
      label: "Delegation",
      done: localDelegation,
      state: localDelegation
        ? "completed"
        : localSetup
          ? "current"
          : "upcoming",
    },
    {
      key: "rooms",
      label: "Rooms",
      done: localRooms,
      state: localRooms
        ? "completed"
        : localDelegation
          ? "current"
          : "upcoming",
    },
    {
      key: "review",
      label: "Review",
      done: localReview,
      state: localReview ? "completed" : "upcoming",
    },
    {
      key: "confirmation",
      label: "Team Confirmation",
      done: localConfirmation,
      state: localConfirmation
        ? "completed"
        : localReview
          ? "current"
          : "upcoming",
    },
    {
      key: "registration_review",
      label: "Registration Review",
      done: localRegistrationReview,
      state:
        reviewStatus === "awaiting_admin"
          ? "current"
          : localRegistrationReview
            ? "completed"
            : "upcoming",
    },
    { key: "deposit", label: "Fixed deposit", done: false, state: "upcoming" },
    { key: "final_delegation_list", label: "Final Delegation List", done: false, state: "upcoming" },
    { key: "remaining_balance", label: "Final payment", done: false, state: "upcoming" },
    { key: "assistant_details", label: "Assistant details", done: false, state: "upcoming" },
    { key: "preparation", label: "Final preparation", done: localPreparation, state: localPreparation ? "completed" : "upcoming" },
    { key: "ready", label: "Tournament Ready", done: false, state: "upcoming" },
  ];
  const stageKeys = [
    "setup",
    "delegation",
    "rooms",
    "review",
    "confirmation",
    "registration_review",
    "deposit",
    "final_delegation_list",
    "remaining_balance",
    "assistant_details",
    "preparation",
    "ready",
  ];
  const serverStages = (data.stages || []).filter((stage: Row) =>
    stageKeys.includes(stage.key),
  );
  const stages = serverStages.length ? serverStages : fallbackStages;
  const current = stages.find((stage: Row) => stage.label === data.current);
  const groupedStages = groupOnboardingStages(stages);
  const currentGroup =
    groupedStages.find((stage: Row) => stage.keys.includes(String(current?.key || ""))) ||
    groupedStages.find((stage: Row) => !stage.done);
  const setupStage = stages.find((stage: Row) => stage.key === "setup");
  const depositOpen =
    data.status === "approved_payment_open" &&
    Number(data.payment?.deposit || 0) > Number(data.payment?.paid || 0);
  const workflow = data.delegation || {};
  const delegationStatus = String(data.delegation_status || workflow.delegation_status || localTeam.delegation_status || "DRAFT");
  const assistantMissing = Number(workflow.assistant_missing_details_count ?? data.review?.unassignedAssistants ?? 0);
  const localAction = !localSetup
    ? "Complete your team setup"
    : !localDelegation
      ? "Complete your delegation"
      : !localRooms
        ? "Assign everyone to a room"
        : reviewStatus === "changes_requested"
          ? "Review the requested changes"
          : reviewStatus === "awaiting_admin"
            ? "No action required — Registration Review is pending"
            : reviewStatus !== "approved_payment_open"
              ? "Review and confirm your tournament information"
              : delegationStatus === "DRAFT"
                ? "Submit your Final Delegation List by 15 February 2027"
                : delegationStatus === "PENDING_APPROVAL"
                  ? "Your Final Delegation List is waiting for PCF BATTLE approval"
                  : depositOpen
                    ? "Pay the fixed deposit of €1,560 by 1 February 2027"
                    : Number(data.payment?.totalOutstanding || 0) > 0
                      ? "Pay the confirmed remaining balance by 1 March 2027"
                      : assistantMissing > 0
                        ? "Complete assistant details by 1 April 2027"
                        : !localPreparation
                          ? "Complete the emergency contact, rooming and individual needs by 1 April 2027"
                          : "Tournament onboarding is complete";
  const displayAction = depositOpen
    ? `Pay the deposit of ${fmtMoney(Number(data.payment.deposit))}`    : !current || (current.key === "setup" && !setupStage?.done)
      ? localAction
      : data.action || localAction;
  const preparationActionPage =
    !hasValue(localTeam.emergency_contact_name) || !hasValue(localTeam.emergency_contact_phone)
      ? "info"
      : !localRooms || Number(data.review?.unassigned || 0) > 0
        ? "rooms"
        : localNeedsMissing
          ? "delegation"
          : null;
  const actionPage = current?.key === "setup"
    ? "info"
    : current?.key === "delegation"
      ? "delegation"
      : current?.key === "rooms"
        ? "rooms"
        : current?.key === "review" ||
            current?.key === "confirmation" ||
            current?.key === "registration_review"
          ? "review"
          : current?.key === "deposit" || current?.key === "remaining_balance"
            ? "finance"
            : current?.key === "final_delegation_list" || current?.key === "assistant_details"
              ? "delegation"
              : current?.key === "preparation"
                ? preparationActionPage
                : depositOpen
                  ? "finance"
                  : null;
  return (    <section
      className={`onboarding-shell panel${actionPage ? " is-clickable" : ""}`}
      aria-label="Tournament onboarding progress"
      onClick={() => actionPage && onNavigate(actionPage)}      onKeyDown={(event) => {
        if (actionPage && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault();
          onNavigate(actionPage);        }
      }}
      role={actionPage ? "button" : undefined}
      tabIndex={actionPage ? 0 : undefined}    >
      <div className="onboarding-heading">
        <div>
          <span className="eyebrow">Team onboarding</span>
          <h2>
            {data.team?.name || teamData?.team?.name || "Tournament setup"}
          </h2>
          <p>
            Complete your tournament information through to Tournament Ready.
          </p>
        </div>
        <span className="onboarding-current">
          {currentGroup?.label || "Team setup"}
        </span>
      </div>
      <div className="onboarding-stepper">
        {groupedStages.map((stage: Row, index: number) => (
          <div
            className={`onboarding-step ${stage.done ? "done" : stage.state === "current" ? "current" : "upcoming"}`}
            key={stage.key}
          >
            <span>{stage.done ? "✓" : index + 1}</span>
            <b>{stage.label}</b>
          </div>
        ))}
      </div>
      <div className="onboarding-action">
        <div>
          <small>Next action</small>
          <strong>{displayAction}</strong>
          {data.payment?.due && <em>Due {fmtDate(data.payment.due)}</em>}
        </div>
        {current && (
          <span className="onboarding-state">
            {current.state === "current"
              ? "Action required"
              : current.state === "completed"
                ? "Completed"
                : "Waiting"}
          </span>
        )}
      </div>
    </section>
  );
}
function TeamOverview({
  refresh,
  onNavigate,
}: {
  refresh: number;
  onNavigate: (page: string) => void;
}) {
  const mine = useData<TeamOverviewPayload>("/my-team", refresh),
    teams = useData("/teams", refresh),
    payload = mine.data;
  const matches = Array.isArray(payload) ? [] : payload?.matches || [];
  return (
    <>
      <TeamOnboardingProgress
        refresh={refresh}
        teamData={payload || undefined}
        onNavigate={onNavigate}
      />
      <div className="cards cost">
        <article>
          <small>Your matches</small>
          <b>{matches.length}</b>
          <em>tournament total</em>
        </article>
        <article>
          <small>Delegation</small>
          <b>{payload?.members?.length || 0} / 16</b>
          <em>maximum 8 players</em>
        </article>
        <article>
          <small>Accommodation</small>
          <b>{fmtMoney(payload?.roomCost || 0)}</b>
          <em>{payload?.rooms?.length || 0} room(s) used</em>
        </article>
      </div>
      <section className="panel">
        <div className="panelhead">
          <h3>Your matches</h3>
        </div>
        {matches.map((m: Row) => (
          <MatchCard
            key={m.id}
            match={m}
            teams={teams.data}
            onChanged={mine.load}
          />
        ))}
      </section>
    </>
  );
}
function TeamInfoV2({
  refresh,
  reload,
  accountEmail,
}: {
  refresh: number;
  reload: () => void;
  accountEmail: string;
}) {
  const teams = useData("/teams", refresh),
    finance = useData<Row>("/finance", refresh),
    team = teams.data[0],
    [busy, setBusy] = useState(false),
    [teamStep, setTeamStep] = useState(1),
    [wizardComplete, setWizardComplete] = useState(false),
    [forceSetup, setForceSetup] = useState(false),
    [setupCompletedThisSession, setSetupCompletedThisSession] = useState(false),
    [removeLogo, setRemoveLogo] = useState(false),
    [logoSelected, setLogoSelected] = useState(false),
    [invoiceRequested, setInvoiceRequested] = useState(Boolean(team?.invoice_requested)),
    [stepValid, setStepValid] = useState(false),
    [wizardRevision, setWizardRevision] = useState(0),
    [teamInfoDirty, setTeamInfoDirty] = useState(false);
  const [reviewData, setReviewData] = useState<Record<string, string>>({});
  const workflow = (finance.data?.team_summaries || []).find((item: Row) => String(item.team_id) === String(team?.id)) || {};
  const delegationStatus = String(team?.delegation_status || workflow.delegation_status || "DRAFT");
  const delegationLocked = delegationStatus !== "DRAFT" ||
    (brusselsDateKey(new Date()) > "2027-02-15" && !team?.delegation_reopened_at);
  const hasEmergencyContact = Boolean(String(team?.emergency_contact_name || "").trim() && String(team?.emergency_contact_phone || "").trim());
  const wizardFormRef = useRef<HTMLFormElement>(null);
  const logoInputRef = useRef<HTMLInputElement>(null);
  const teamSteps = [
    "Team name",
    "Country",
    "Team logo",
    "Contact details",
    "Delegation",
    "Invoice",
    "Review",
  ];
  useEffect(() => {
    setInvoiceRequested(Boolean(team?.invoice_requested));
  }, [team?.id, team?.invoice_requested]);
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get("setup") !== "1") return;
    const pendingKey = teamSetupPendingKey(accountEmail);
    if (pendingKey) localStorage.setItem(pendingKey, "true");
    setForceSetup(true);
    url.searchParams.delete("setup");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  }, []);
  useEffect(() => {
    if (team?.id) {
      const pendingKey = teamSetupPendingKey(accountEmail);
      if (forceSetup && pendingKey) localStorage.setItem(pendingKey, "true");
      const locallyComplete = localStorage.getItem(`team-info-wizard-complete:${team.id}`) === "true";
      const serverSetupPending = Number(team.portal_setup_completed ?? 1) === 0;
      const hasRequiredDetails = hasRequiredTeamSetupDetails(team);
      const setupPending = forceSetup || (!setupCompletedThisSession && !hasRequiredDetails && (serverSetupPending || (pendingKey && localStorage.getItem(pendingKey) === "true")));
      setWizardComplete(
        !setupPending && (locallyComplete || hasRequiredDetails),
      );
    }
  }, [team?.id, team?.portal_setup_completed, forceSetup, accountEmail, setupCompletedThisSession]);
  function readStepValidity() {
    const form = wizardFormRef.current;
    if (!form) return;
    const formData = new FormData(form);
    const value = (name: string) => String(formData.get(name) || "").trim();
    let valid = true;
    if (teamStep === 1) valid = Boolean(value("name"));
    if (teamStep === 2) valid = Boolean(value("address_country"));
    if (teamStep === 3) {
      const logoFile = formData.get("logo_file");
      const hasLogo = (Boolean(team.logo) && !removeLogo) || (logoFile instanceof File && logoFile.size > 0);
      valid = hasLogo;
    }
    if (teamStep === 4) {
      valid = Boolean(value("contact_person")) &&
        /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value("contact_email"));
    }
    if (teamStep === 5) {
      const expected = delegationLocked ? Number(team?.expected_delegation_size) : Number(value("expected_delegation_size"));
      valid = Number.isInteger(expected) && expected >= 1 && expected <= 16;
    }
    if (teamStep === 6) {
      valid = !invoiceRequested || (
        Boolean(value("billing_name")) &&
        Boolean(value("billing_address")) &&
        Boolean(value("billing_postal_code")) &&
        Boolean(value("billing_city")) &&
        Boolean(value("billing_country"))
      );
    }
    setStepValid(valid);
  }
  useEffect(() => { readStepValidity(); }, [teamStep, invoiceRequested, wizardRevision, team, removeLogo, logoSelected, delegationLocked]);
  function handleWizardInput() {
    const form = wizardFormRef.current;
    if (form) {
      const values = Object.fromEntries(new FormData(form).entries());
      setReviewData(Object.fromEntries(Object.entries(values).map(([key, value]) => [
        key,
        value instanceof File ? value.name : String(value),
      ])));
    }
    setWizardRevision((value) => value + 1);
    readStepValidity();
  }
  if (!team)
    return <section className="panel">Loading team information…</section>;
  async function save(e?: FormEvent<HTMLFormElement>) {
    e?.preventDefault();
    const form = e?.currentTarget || wizardFormRef.current;
    if (!form || !form.reportValidity()) return;
    const b: any = Object.fromEntries(new FormData(form)),
      logoFile = b.logo_file;
    b.emergency_contact_phone = combinePhoneNumberWithCode(b.emergency_contact_phone_country_code, b.emergency_contact_phone_number);
    delete b.emergency_contact_phone_country_code;
    delete b.emergency_contact_phone_number;
    const country = String(b.address_country || "").trim();
    if (!country) {
      toast.error("Select a country before saving.");
      return;
    }
    const contactEmail = String(b.contact_email || "").trim();
    const expectedDelegation = Number(b.expected_delegation_size ?? team.expected_delegation_size);
    const hasLogoFile = logoFile instanceof File && logoFile.size > 0;
    if ((!team.logo || removeLogo) && !hasLogoFile) {
      toast.error("A team logo is required. Upload one before saving.");
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)) {
      toast.error("Enter a valid contact email address.");
      return;
    }
    if (!Number.isInteger(expectedDelegation) || expectedDelegation < 1 || expectedDelegation > 16) {
      toast.error("Expected delegation size must be a whole number between 1 and 16.");
      return;
    }
    setBusy(true);
    try {
      if (removeLogo) b.logo = null;
      else if (logoFile instanceof File && logoFile.size) {
        b.logo = (await uploadFile(logoFile)).url;
      }
      delete b.logo_file;
      b.invoice_requested = b.invoice_requested ? 1 : 0;
      const allowedTeamFields = new Set([
        "name", "address_country", "contact_person", "contact_email",
        "emergency_contact_name", "emergency_contact_phone", "expected_delegation_size", "logo", "invoice_requested",
        "billing_address", "billing_name", "vat_number", "billing_postal_code",
        "billing_city", "billing_country",
      ]);
      for (const key of Object.keys(b)) if (!allowedTeamFields.has(key)) delete b[key];
      await api(`/teams/${team.id}`, {
        method: "PUT",
        body: JSON.stringify(b),
      });
      toast.success("Team information saved");
      setTeamInfoDirty(false);
      setRemoveLogo(false);
      setLogoSelected(false);
      const pendingKey = teamSetupPendingKey(accountEmail);
      if (pendingKey) localStorage.removeItem(pendingKey);
      localStorage.setItem(`team-info-wizard-complete:${team.id}`, "true");
      setSetupCompletedThisSession(true);
      setWizardComplete(true);
      setForceSetup(false);
      reload();
    } catch (err: unknown) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  if (wizardComplete) {
    return (
      <section className="panel team-information-panel">
        <div className="panelhead">
          <h3>Team information</h3>
        </div>
        {!hasEmergencyContact && (
          <div
            className="team-info-deadline is-pending"
            role="status"
            aria-live="polite"
          >
            <div>
              <strong>Tournament contact details are still needed</strong>
              <span>Complete both fields by 1 April 2027.</span>
            </div>
            <span className="team-info-deadline-date">Due 1 April 2027</span>
          </div>
        )}
        <form
          key={JSON.stringify(team)}
          className="portal-form team-info-edit-form"
          onSubmit={save}
          onInput={() => setTeamInfoDirty(true)}
          onChange={() => setTeamInfoDirty(true)}
        >
          <section className="team-info-section" role="group" aria-labelledby="team-profile-heading">
            <div className="team-info-section-heading">
              <h4 id="team-profile-heading">Team profile</h4>
              <p>Set the team name, home country and logo shown in tournament information.</p>
            </div>
            <div className="team-info-section-grid">
              <Field label="Team name" name="name" defaultValue={team.name} required />
              <TeamCountryField defaultValue={team.address_country || ""} />
              <div className="team-logo-upload-field">
              <Field
                label="Team logo"
                name="logo_file"
                required={!team.logo || removeLogo}
                children={
                  <div className="file-picker-control">
                    <input
                      ref={logoInputRef}
                      name="logo_file"
                      type="file"
                      accept="image/*"
                      required={!team.logo || removeLogo}
                      onChange={(event) => {
                        setLogoSelected(Boolean(event.target.files?.length));
                        setRemoveLogo(false);
                      }}
                    />
                    {logoSelected && (
                      <button
                        className="btn small icon-only"
                        type="button"
                        title="Clear selected logo file"
                        aria-label="Clear selected logo file"
                        onClick={() => {
                          if (logoInputRef.current) logoInputRef.current.value = "";
                          setLogoSelected(false);
                          setTeamInfoDirty(true);
                        }}
                      >
                        <Trash2 />
                      </button>
                    )}
                  </div>
                }
              />
              <p className="wizard-help">Maximum upload size: 10 MB. Recommended file: PNG with a transparent background.</p>
              </div>
              {(team.logo || removeLogo) && (
                <div className="team-media-control">
                  {team.logo && (
                    <img className="logo-preview" src={team.logo} alt="Current team logo" />
                  )}
                  <button
                    className="btn danger small"
                    type="button"
                    onClick={() => {
                      setRemoveLogo(true);
                      setTeamInfoDirty(true);
                    }}
                  >
                    {removeLogo ? "Logo will be removed" : "Remove logo"}
                  </button>
                </div>
              )}
            </div>
          </section>

          <section className="team-info-section" role="group" aria-labelledby="team-contact-heading">
            <div className="team-info-section-heading">
              <h4 id="team-contact-heading">Main contact</h4>
              <p>Use a contact who can respond to tournament updates.</p>
            </div>
            <div className="team-info-section-grid">
              <Field label="Contact person" name="contact_person" defaultValue={team.contact_person} required />
              <Field label="Contact email" name="contact_email" type="email" defaultValue={team.contact_email || accountEmail} required />
              
            </div>
          </section>

          <section className="team-info-section" role="group" aria-labelledby="team-delegation-heading">
            <div className="team-info-section-heading">
              <h4 id="team-delegation-heading">Delegation</h4>
              <p>Enter the expected number of people in your delegation. The maximum is 16.</p>
            </div>
            <div className="team-info-section-grid">
              <Field
                label="Expected delegation size"
                name="expected_delegation_size"
                children={
                  <input
                    name="expected_delegation_size"
                    type="number"
                    min={1}
                    max={16}
                    defaultValue={team.expected_delegation_size ?? ""}
                    required
                    disabled={delegationLocked}
                  />
                }
              />
              {delegationLocked && (
                <p className="form-help wide team-info-locked-note">
                  <strong>The delegation size is locked after the Final Delegation List is submitted.</strong> Contact PCF BATTLE to request an exceptional change.
                </p>
              )}
            </div>
          </section>

          <section className="team-info-section" role="group" aria-labelledby="team-emergency-heading">
            <div className="team-info-section-heading">
              <h4 id="team-emergency-heading">Tournament Contact</h4>
              <p>The person we can contact regarding your team during the tournament. Complete this section by 1 April 2027.</p>
            </div>
            <div className="team-info-section-grid">
              <Field label="Tournament contact name" name="emergency_contact_name" defaultValue={team.emergency_contact_name || ""} />
              <PhoneField label="Tournament contact phone number" name="emergency_contact_phone_number" countryCodeName="emergency_contact_phone_country_code" defaultValue={team.emergency_contact_phone || ""} />
            </div>
          </section>

          <section className="team-info-section" role="group" aria-labelledby="team-invoice-heading">
            <div className="team-info-section-heading">
              <h4 id="team-invoice-heading">Invoice details</h4>
              <p>Provide billing details if your team needs an invoice.</p>
            </div>
            <label className="portal-field wide checkbox-field">
              <input
                name="invoice_requested"
                type="checkbox"
                value="1"
                checked={invoiceRequested}
                onChange={(event) => setInvoiceRequested(event.target.checked)}
              />
              <span>We need an invoice for the team.</span>
            </label>
            <fieldset
              className="team-invoice-fieldset"
              disabled={!invoiceRequested}
              hidden={!invoiceRequested}
            >
              <legend>Billing details</legend>
              <div className="team-info-section-grid">
                <Field label="Billing name / organisation" name="billing_name" defaultValue={team.billing_name || ""} required />
                <Field label="VAT / company number (optional)" name="vat_number" defaultValue={team.vat_number || ""} />
                <Field label="Street and house number" name="billing_address" defaultValue={team.billing_address || ""} required />
                <Field label="Postal code" name="billing_postal_code" defaultValue={team.billing_postal_code || ""} required />
                <Field label="City" name="billing_city" defaultValue={team.billing_city || ""} required />
                <Field label="Country" name="billing_country" defaultValue={team.billing_country || ""} required />
              </div>
            </fieldset>
          </section>

          <div className="team-info-savebar" aria-live="polite">
            <span>{teamInfoDirty ? "Unsaved changes" : "All changes saved"}</span>
            <button
              className="btn primary"
              type="submit"
              disabled={busy || !teamInfoDirty}
              aria-busy={busy}
            >
              {busy ? "Saving…" : "Save changes"}
            </button>
          </div>
        </form>
      </section>
    );
  }
  return (
    <section className="panel team-information-panel">
      <div className="panelhead">
        <h3>Team information</h3>
      </div>
      <form ref={wizardFormRef} className="portal-form wizard-form team-portal-info-wizard" onInput={handleWizardInput} onChange={handleWizardInput} onSubmit={(event) => event.preventDefault()}>
        <div className="wizard-topbar wizard-progress-bar" aria-label="Team information progress">
          {teamSteps.map((label, index) => (
            <button type="button" key={label} disabled={index + 1 > teamStep + 1 || (index + 1 === teamStep + 1 && !stepValid)} className={teamStep === index + 1 ? "active" : teamStep > index + 1 ? "complete" : ""} onClick={() => { if (index + 1 <= teamStep + 1 && (index + 1 <= teamStep || stepValid)) setTeamStep(index + 1); }}>
              <span>{index + 1}</span>{label}
            </button>
          ))}
        </div>
        <div className="wizard-content">
          <div className="wizard-content-inner">
            <div className="wizard-question">
              <div className="wizard-question-icon"><UserRoundCog /></div>
              <h3>{teamStep === 1 ? "What is the team name?" : teamStep === 2 ? "Where is the team from?" : teamStep === 3 ? "Update the team logo" : teamStep === 4 ? "Who is the main team contact?" : teamStep === 5 ? "How large is the delegation?" : teamStep === 6 ? "Does the team need an invoice?" : "Review team information"}</h3>
              
            </div>
            <div hidden={teamStep !== 1}>
              <Field label="Team name" name="name" defaultValue={team.name} required />
            </div>
            <div hidden={teamStep !== 2}>
              <TeamCountryField defaultValue={team.address_country || ""} />
            </div>
            <div hidden={teamStep !== 3} className="team-identity-step">
              <Field label="Team logo" name="logo_file" type="file" required={!team.logo || removeLogo} children={<div className="file-picker-control"><input ref={logoInputRef} name="logo_file" type="file" accept="image/*" required={!team.logo || removeLogo} onChange={(event) => { setLogoSelected(Boolean(event.target.files?.length)); setRemoveLogo(false); }} />{logoSelected && <button className="btn small icon-only" type="button" title="Clear selected logo file" aria-label="Clear selected logo file" onClick={() => { if (logoInputRef.current) logoInputRef.current.value = ""; setLogoSelected(false); }}><Trash2 /></button>}</div>} />
              <p className="wizard-help">Maximum upload size: 10 MB. Recommended file: PNG with a transparent background.</p>
              {(team.logo || removeLogo) && <div className="team-media-control"><img className="logo-preview" src={team.logo || undefined} alt={team.logo ? "Current team logo" : ""} />{team.logo && <button className="btn danger small" type="button" onClick={() => setRemoveLogo(true)}>{removeLogo ? "Logo will be removed" : "Remove team logo"}</button>}</div>}
            </div>
            <div hidden={teamStep !== 4} className="team-contact-details-step">
              <Field label="Contact full name" name="contact_person" defaultValue={team.contact_person} required />
              <Field label="Contact email address" name="contact_email" type="email" defaultValue={team.contact_email || accountEmail} required />
              
              <div className="team-info-section">
                <div className="team-info-section-heading"><h4>Tournament Contact</h4><p>The person we can contact regarding your team during the tournament. Complete this section by 1 April 2027.</p></div>
                <div className="team-info-section-grid">
                  <Field label="Tournament contact name" name="emergency_contact_name" defaultValue={team.emergency_contact_name || ""} />
                  <PhoneField label="Tournament contact phone number" name="emergency_contact_phone_number" countryCodeName="emergency_contact_phone_country_code" defaultValue={team.emergency_contact_phone || ""} />
                </div>
              </div>
            </div>
            <div hidden={teamStep !== 5}>
              <Field label="Enter the expected number of people in your delegation (maximum 16)." name="expected_delegation_size" required children={<input name="expected_delegation_size" type="number" min={1} max={16} defaultValue={team.expected_delegation_size ?? ""} required disabled={delegationLocked} />} />
              {delegationLocked && (
                <p className="wizard-help">
                  The delegation size is locked after the Final Delegation List is submitted. Contact PCF BATTLE to request an exceptional change.
                </p>
              )}
            </div>
            <div hidden={teamStep !== 6} className="team-invoice-options-step">
              <label className="portal-field wide checkbox-field"><input name="invoice_requested" type="checkbox" value="1" checked={invoiceRequested} onChange={(event) => { setInvoiceRequested(event.target.checked); setWizardRevision((value) => value + 1); }} /><span>I would like to receive an invoice during payment for administration.</span></label>
              {invoiceRequested && <div className="team-invoice-fields">
                <div className="team-invoice-row"><Field label="Billing name / organisation" name="billing_name" defaultValue={team.billing_name || ""} required /><Field label="VAT / company number (optional)" name="vat_number" defaultValue={team.vat_number || ""} /></div>
                <div className="team-invoice-row"><Field label="Street and house number" name="billing_address" defaultValue={team.billing_address || ""} required /><Field label="Postal code" name="billing_postal_code" defaultValue={team.billing_postal_code || ""} required /></div>
                <div className="team-invoice-row"><Field label="City" name="billing_city" defaultValue={team.billing_city || ""} required /><Field label="Country" name="billing_country" defaultValue={team.billing_country || ""} required /></div>
              </div>}
            </div>
            <div hidden={teamStep !== 7} className="team-wizard-review">
              <h4>Review team information</h4>
              <p>Check the details below, then save your changes.</p>
              <div className="team-wizard-review-actions" aria-label="Edit information sections">
                <button type="button" className="btn small" onClick={() => setTeamStep(1)}>Edit team profile</button>
                <button type="button" className="btn small" onClick={() => setTeamStep(4)}>Edit contacts</button>
                <button type="button" className="btn small" onClick={() => setTeamStep(5)}>Edit delegation</button>
                <button type="button" className="btn small" onClick={() => setTeamStep(6)}>Edit invoice</button>
              </div>
              <dl className="team-info-review-list">
                <div><dt>Team name</dt><dd>{reviewData.name || team.name || "Not provided"}</dd></div>
                <div><dt>Country</dt><dd>{reviewData.address_country || team.address_country || "Not provided"}</dd></div>
                <div><dt>Contact person</dt><dd>{reviewData.contact_person || team.contact_person || "Not provided"}</dd></div>
                <div><dt>Contact email</dt><dd>{reviewData.contact_email || team.contact_email || accountEmail || "Not provided"}</dd></div>
                <div><dt>Tournament contact</dt><dd>{reviewData.emergency_contact_name || team.emergency_contact_name || "Not provided"}</dd></div>
                <div><dt>Tournament phone</dt><dd>{reviewData.emergency_contact_phone || team.emergency_contact_phone || "Not provided"}</dd></div>
                <div><dt>Expected delegation</dt><dd>{reviewData.expected_delegation_size || String(team.expected_delegation_size || "Not provided")}</dd></div>
                <div><dt>Team logo</dt><dd>{removeLogo ? "Will be removed" : logoSelected ? "New logo selected" : team.logo ? "Uploaded" : "Not uploaded"}</dd></div>
                <div><dt>Invoice</dt><dd>{invoiceRequested ? reviewData.billing_name || team.billing_name || "Details added" : "Not requested"}</dd></div>
              </dl>
            </div>
          </div>
        </div>
        <div className="wizard-footer">
          <div className="wizard-footer-row">
            <div className="wizard-footer-back">
              {teamStep > 1 && <button type="button" className="btn" onClick={() => setTeamStep((step) => step - 1)}>Back</button>}
            </div>
            <div className="wizard-footer-next">
              {teamStep < teamSteps.length ? <button type="button" className="btn primary" disabled={!stepValid} onClick={() => setTeamStep((step) => step + 1)}>Next <span aria-hidden="true">→</span></button> : <button type="button" className="btn primary" disabled={busy} aria-busy={busy} onClick={() => { void save(); }}>{busy ? "Saving…" : "Save changes"}</button>}
            </div>
          </div>
        </div>
      </form>
    </section>
  );
}
function TournamentInfoCard({ icon, label, value, note }: { icon: ReactNode; label: string; value: ReactNode; note: ReactNode }) {
  return (
    <article className="tournament-info-card">
      <div className="tournament-info-card-main">
        <span className="tournament-info-icon" aria-hidden="true">{icon}</span>
        <span className="tournament-info-card-divider" aria-hidden="true" />
        <div className="tournament-info-card-heading">
          <span className="tournament-info-card-label">{label}</span>
          <h3 className="tournament-info-card-value">{value}</h3>
        </div>
      </div>
      <div className="tournament-info-card-note">
        <Info aria-hidden="true" />
        <div className="tournament-info-card-note-copy">{note}</div>
      </div>
    </article>
  );
}

function TeamTournamentInfo({ refresh }: { refresh: number }) {
  const guide = useData<Row>("/team-tournament-info", refresh);
  const tournament = guide.data?.tournament;
  const settings = guide.data?.paymentDates || {};
  const formatDate = (value: string, fallback: string) => {
    const date = String(value || fallback).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
    return new Intl.DateTimeFormat("en-GB", {
      day: "numeric",
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    }).format(new Date(date + "T00:00:00Z"));
  };
  const venueName = String(tournament?.venue_name || "").trim() || PCF_BATTLE_2027.venue.name;
  const venueAddress = String(tournament?.venue_address || "").trim() || PCF_BATTLE_2027.venue.address;
  const hotelName = String(tournament?.hotel_name || "").trim() || PCF_BATTLE_2027.hotel.name;
  const hotelAddress = String(tournament?.hotel_address || "").trim() || PCF_BATTLE_2027.hotel.address;
  const venueMapUrl = "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(venueName + ", " + venueAddress);
  const hotelMapUrl = "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(hotelName + ", " + hotelAddress);

  return (
    <div className="tournament-info-page">
      <section className="tournament-info-section" aria-labelledby="tournament-dates-title">
        <div className="practical-section-heading compact">
          <h2 id="tournament-dates-title">Tournament dates</h2>
        </div>
        <div className="tournament-card-grid tournament-date-grid">
          <TournamentInfoCard icon={<CalendarDays />} label="ARRIVAL" value={PCF_BATTLE_2027.arrival} note="Team arrival day in Leuven." />
          <TournamentInfoCard icon={<CalendarDays />} label="COMPETITION DAYS" value={PCF_BATTLE_2027.competitionDays} note="The tournament games take place on these dates." />
          <TournamentInfoCard icon={<CalendarDays />} label="DEPARTURE" value={PCF_BATTLE_2027.departure} note="Departure after the tournament." />
        </div>
      </section>

      <section className="tournament-info-section" aria-labelledby="tournament-important-dates-title">
        <div className="practical-section-heading compact">
          <h2 id="tournament-important-dates-title">Important dates</h2>
        </div>
        <div className="tournament-card-grid tournament-important-dates-grid">
          <TournamentInfoCard
            icon={<CalendarDays />}
            label="DEPOSIT PAYMENT"
            value="1 February 2027"
            note="Pay the fixed €1,560 deposit by this date."
          />
          <TournamentInfoCard
            icon={<CalendarDays />}
            label="FINAL DELEGATION LIST"
            value="15 February 2027"
            note="Submit the confirmed delegation size and player list by this date."
          />
          <TournamentInfoCard
            icon={<CalendarDays />}
            label="FINAL PAYMENT"
            value="1 March 2027"
            note="Pay the remaining amount based on your confirmed delegation."
          />
          <TournamentInfoCard
            icon={<CalendarDays />}
            label="GROUP ANNOUNCEMENTS"
            value="31 March 2027"
            note="The tournament groups will be announced on this date."
          />
          <TournamentInfoCard
            icon={<CalendarDays />}
            label="ASSISTANT DETAILS"
            value="1 April 2027"
            note="Complete or update assistant details by this date."
          />
        </div>
      </section>

      <section className="tournament-info-section" aria-labelledby="tournament-locations-title">
        <div className="practical-section-heading compact">
          <h2 id="tournament-locations-title">Sports hall and hotel</h2>
          <p>Addresses and map links for both locations.</p>
        </div>
        <div className="tournament-card-grid tournament-location-grid">
          <TournamentInfoCard
            icon={<MapPin />}
            label="SPORTS HALL"
            value={venueName}
            note={<><address>{venueAddress}</address><a className="practical-map-link" href={venueMapUrl} target="_blank" rel="noreferrer"><MapPin aria-hidden="true" />Open in Google Maps</a></>}
          />
          <TournamentInfoCard
            icon={<Hotel />}
            label="HOTEL"
            value={hotelName}
            note={<><address>{hotelAddress}</address><a className="practical-map-link" href={hotelMapUrl} target="_blank" rel="noreferrer"><MapPin aria-hidden="true" />Open in Google Maps</a></>}
          />
        </div>
      </section>

      <section className="tournament-info-section" aria-labelledby="tournament-payments-title">
        <div className="practical-section-heading compact">
          <h2 id="tournament-payments-title">Participation fee and payments</h2>
        </div>
        <div className="tournament-card-grid">
          <TournamentInfoCard icon={<Euro />} label="PARTICIPATION FEE" value={"€" + PCF_BATTLE_2027.participationFee + " per person"} note="The fee applies to each confirmed member of your delegation." />
          <TournamentInfoCard icon={<Euro />} label="FIXED DEPOSIT" value="€1,560" note="A fixed deposit based on 16 members is due on 1 February 2027." />
          <TournamentInfoCard icon={<CircleDollarSign />} label="REMAINING BALANCE" value="Confirmed fee − deposit paid" note="The remaining balance is based on your confirmed delegation size and the deposit payment recorded by PCF BATTLE. It is due on 1 March 2027." />
        </div>
      </section>

      <section className="tournament-info-section" aria-labelledby="tournament-delegation-title">
        <div className="practical-section-heading compact">
          <h2 id="tournament-delegation-title">Delegation</h2>
        </div>
        <div className="tournament-card-grid tournament-delegation-grid">
          <TournamentInfoCard icon={<Users />} label="TEAM DELEGATION" value={"Up to " + PCF_BATTLE_2027.delegationLimit + " people"} note={"Each team may bring a delegation of up to " + PCF_BATTLE_2027.delegationLimit + " people."} />
          <TournamentInfoCard icon={<Trophy />} label="PLAYER LIMIT" value={"Up to " + PCF_BATTLE_2027.playerLimit + " players"} note="Players are included in the team's total delegation." />
          <TournamentInfoCard icon={<Shield />} label="REFEREES" value="Provided by the organisation" note="All referees will be provided by the organisation in collaboration with IPCH." />
        </div>
      </section>

      <section className="tournament-info-section" aria-labelledby="tournament-meals-title">
        <div className="practical-section-heading compact">
          <h2 id="tournament-meals-title">Meals</h2>
        </div>
        <div className="tournament-card-grid tournament-meals-grid">
          <TournamentInfoCard icon={<Utensils />} label="BREAKFAST" value="Every morning" note="Breakfast is provided every morning during your stay." />
          <TournamentInfoCard icon={<Utensils />} label="LUNCH" value="1 and 2 May 2027" note="Lunch is provided on both competition days." />
          <TournamentInfoCard icon={<Utensils />} label="DINNER" value="2 May 2027" note="Dinner is provided on this date." />
          <TournamentInfoCard icon={<Utensils />} label="OTHER MEALS" value="Team responsibility" note="All other meals are the responsibility of your delegation." />
        </div>
      </section>

      <section className="tournament-info-section" aria-labelledby="tournament-selected-teams-title">
        <div className="practical-section-heading compact">
          <h2 id="tournament-selected-teams-title">Selected teams</h2>
          <p>Eight teams will take part in the tournament with groups to be announced later.</p>
        </div>
        <div className="practical-additional-grid tournament-selected-teams">
          {PCF_BATTLE_2027.selectedTeams.map((team, index) => (
            <article key={team.name}>
              <span className="tournament-team-number">{String(index + 1).padStart(2, "0")}</span>
              <div><h3>{team.name}</h3><p>{team.country}</p></div>
            </article>
          ))}
        </div>
      </section>
    </div>
  );
}
function Documents({ refresh }: { refresh: number }) {
  const links = useData("/links", refresh);
  return (
    <section className="panel">
      <div className="panelhead">
        <h3>Documents and resources</h3>
      </div>
      <div className="docs">
        {links.data
          .filter((l) => l.category !== "Sponsor")
          .map((l) => (
            <a href={l.url} download key={l.id}>
              <FileText />
              <span>
                <b>{l.title}</b>
                <small>{l.description || l.category}</small>
              </span>
              <Download aria-hidden="true" />
            </a>
          ))}
      </div>
    </section>
  );
}

type MvpPayload = {
  enabled?: boolean;
  assistant_coach_eligible?: boolean;
  candidates?: Row[];
  referees?: Row[];
  voteSummary?: Record<string, Record<string, number>>;
  voteProgress?: { voted?: number; total?: number };
  votedCategories?: string[];
};
type MvpCandidateRow = Row & { category: string };

const MVP_CATEGORIES = [
  ["BEST_KEEPER", "Best Goalkeeper"],
  ["BEST_T_STICK", "Best T-stick Player"],
  ["BEST_HANDSTICK_UNDER_3", "Best Handstick Player — under 3 points"],
  ["BEST_HANDSTICK_3_PLUS", "Best Handstick Player — 3 points and above"],
  ["BEST_REFEREE", "Best Referee"],
  ["BEST_COACH", "Best Coach"],
] as const;

function MvpCandidate({
  candidate,
  selected,
  onSelect,
  votes,
  total,
}: {
  candidate: Row;
  selected?: boolean;
  onSelect?: () => void;
  votes: number;
  total: number;
}) {
  const percentage = total ? Math.round((votes / total) * 100) : 0;
  return (
    <button
      type="button"
      className={`mvp-choice${selected ? " selected" : ""}`}
      onClick={onSelect}
      disabled={!onSelect}
    >
      <span className="mvp-rank">{candidate.name?.slice(0, 1) || "?"}</span>
      <span className="mvp-choice-content">
        <strong>{candidate.name || "Unnamed candidate"}</strong>
        <small>
          {candidate.team_name || "Tournament referee"} ·{" "}
          {candidate.member_type === "PLAYER"
            ? `${candidate.player_role || "Player"} · ${candidate.classification_points ?? "—"} points`
            : candidate.member_type === "COACH"
              ? "Coach"
              : candidate.staff_role || "Referee"}
        </small>
        <span className="mvp-bar">
          <i style={{ width: `${percentage}%` }} />
        </span>
      </span>
      <span className="mvp-count">
        <b>{votes}</b>
        <small>{percentage}%</small>
      </span>
    </button>
  );
}

function MvpVoting({
  refresh,
  admin = false,
}: {
  refresh: number;
  admin?: boolean;
}) {
  const data = useData<MvpPayload>("/mvp/candidates", refresh);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [resetPassword, setResetPassword] = useState("");
  const candidates: MvpCandidateRow[] = [
    ...(data.data.candidates || []).map((candidate) => ({
      ...candidate,
      category: String(candidate.category || ""),
    })),
    ...(data.data.referees || []).map((referee) => ({
      ...referee,
      category: "BEST_REFEREE",
    })),
  ];
  const getCandidates = (category: string) =>
    candidates.filter((candidate) => candidate.category === category);
  const label = MVP_CATEGORIES[step]?.[1] || "Review your votes";
  const submit = async () => {
    setBusy(true);
    try {
      const pending = MVP_CATEGORIES.map(([category, title]) => {
        const candidate_id = answers[category];
        if (!candidate_id)
          throw new Error(`Please select a candidate for ${title}.`);
        return api("/mvp/vote", {
          method: "POST",
          body: JSON.stringify({ category, candidate_id }),
        }).catch((error: unknown) => {
          throw new Error(`${title}: ${errorMessage(error)}`);
        });
      });
      await Promise.all(pending);
      setSubmitted(true);
      toast.success("All votes submitted");
    } catch (error: unknown) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  const toggle = async () => {
    try {
      await api("/mvp/settings", {
        method: "POST",
        body: JSON.stringify({
          enabled: !data.data.enabled,
          assistant_coach_eligible: data.data.assistant_coach_eligible,
        }),
      });
      data.load();
    } catch (error: unknown) {
      toast.error(errorMessage(error));
    }
  };
  const resetVotes = async () => {
    if (!resetPassword) {
      toast.error("Enter the admin password first.");
      return;
    }
    if (
      !window.confirm(
        "Reset all MVP votes for the active tournament? This cannot be undone.",
      )
    )
      return;
    setBusy(true);
    try {
      await api("/mvp/reset", {
        method: "POST",
        body: JSON.stringify({ password: resetPassword }),
      });
      setResetPassword("");
      toast.success("MVP votes reset");
      data.load();
    } catch (error: unknown) {
      toast.error(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };
  if (data.loading)
    return (
      <section className="panel">
        <p className="muted">Loading MVP voting…</p>
      </section>
    );
  if (admin)
    return (
      <section className="panel mvp-panel">
        <div className="panelhead mvp-heading">
          <div>
            <span className="eyebrow">Awards</span>
            <h3>MVP voting overview</h3>
            <p className="muted">
              Live results from referee votes, grouped by official award
              category.
            </p>
            <div className="mvp-progress-summary">
              <strong>
                {data.data.voteProgress?.voted || 0} of{" "}
                {data.data.voteProgress?.total || 0}
              </strong>
              <span>referees have voted</span>
            </div>
          </div>
          <div className="mvp-actions">
            <span
              className={`mvp-status ${data.data.enabled ? "open" : "closed"}`}
            >
              {data.data.enabled ? "Voting open" : "Voting closed"}
            </span>
            <button className="btn primary" onClick={() => void toggle()}>
              {data.data.enabled ? "Close voting" : "Open voting"}
            </button>
          </div>
        </div>
        <div className="mvp-category-grid">
          {MVP_CATEGORIES.map(([category, title]) => {
            const list = getCandidates(category);
            const summary = data.data.voteSummary?.[category] || {};
            const total = Object.values(summary).reduce(
              (sum, count) => sum + Number(count),
              0,
            );
            return (
              <article className="mvp-result-card" key={category}>
                <div className="mvp-card-title">
                  <div>
                    <span className="eyebrow">Award category</span>
                    <h4>{title}</h4>
                  </div>
                  <strong>
                    {total}
                    <small> votes</small>
                  </strong>
                </div>
                {list.length ? (
                  [...list]
                    .sort(
                      (a, b) =>
                        Number(summary[String(b.id)] || 0) -
                        Number(summary[String(a.id)] || 0),
                    )
                    .map((candidate) => (
                      <MvpCandidate
                        key={candidate.id}
                        candidate={candidate}
                        votes={Number(summary[String(candidate.id)] || 0)}
                        total={total}
                      />
                    ))
                ) : (
                  <p className="muted">No eligible candidates yet.</p>
                )}
              </article>
            );
          })}
        </div>
        <div className="mvp-reset">
          <div>
            <strong>Reset votes</strong>
            <small>
              Deletes all votes for this active tournament. Candidates and
              settings stay unchanged.
            </small>
          </div>
          <div className="mvp-reset-controls">
            <input
              type="password"
              value={resetPassword}
              onChange={(event) => setResetPassword(event.target.value)}
              placeholder="Admin password"
              autoComplete="current-password"
            />
            <button
              className="btn danger"
              disabled={busy || !resetPassword}
              onClick={() => void resetVotes()}
            >
              Reset MVP votes
            </button>
          </div>
        </div>
      </section>
    );
  if (!data.data.enabled)
    return (
      <section className="panel mvp-panel mvp-closed">
        <span className="mvp-status closed">Voting closed</span>
        <h3>MVP voting is not open yet</h3>
        <p className="muted">
          The tournament administrators will open the voting when the candidate
          review is complete.
        </p>
      </section>
    );
  if (
    submitted ||
    (data.data.votedCategories?.length || 0) >= MVP_CATEGORIES.length
  )
    return (
      <section className="panel mvp-panel mvp-closed">
        <span className="mvp-status open">Vote submitted</span>
        <h3>Your MVP vote has been recorded</h3>
        <p className="muted">
          You can vote only once in each award category. Your submitted choices
          cannot be changed.
        </p>
      </section>
    );
  if (step === MVP_CATEGORIES.length)
    return (
      <section className="panel mvp-panel mvp-wizard">
        <div className="mvp-heading">
          <span className="eyebrow">Final review</span>
          <h3>Ready to submit?</h3>
          <p className="muted">
            Check your choices. You can go back to change any category before
            submitting.
          </p>
        </div>
        <div className="mvp-review">
          {MVP_CATEGORIES.map(([category, title]) => {
            const candidate = candidates.find(
              (item) =>
                item.category === category &&
                String(item.id) === answers[category],
            );
            return (
              <div key={category}>
                <span>{title}</span>
                <strong>{candidate?.name || "Not selected"}</strong>
              </div>
            );
          })}
        </div>
        <div className="mvp-wizard-actions">
          <button className="btn" onClick={() => setStep(step - 1)}>
            Back
          </button>
          <button
            className="btn primary"
            disabled={
              busy || Object.keys(answers).length !== MVP_CATEGORIES.length
            }
            onClick={() => void submit()}
          >
            {busy ? "Submitting…" : "Submit votes"}
          </button>
        </div>
      </section>
    );
  const list = getCandidates(MVP_CATEGORIES[step][0]);
  return (
    <section className="panel mvp-panel mvp-wizard">
      <div className="mvp-stepper">
        {MVP_CATEGORIES.map(([, title], index) => (
          <span
            className={index === step ? "active" : index < step ? "done" : ""}
            key={title}
          >
            {index + 1}
          </span>
        ))}
      </div>
      <div className="mvp-heading">
        <span className="eyebrow">
          Step {step + 1} of {MVP_CATEGORIES.length}
        </span>
        <h3>{label}</h3>
        <p className="muted">
          Select one candidate. Your vote will be submitted at the end.
        </p>
      </div>
      <div className="mvp-vote-list">
        {list.length ? (
          list.map((candidate) => (
            <MvpCandidate
              key={candidate.id}
              candidate={candidate}
              selected={
                answers[MVP_CATEGORIES[step][0]] === String(candidate.id)
              }
              onSelect={() =>
                setAnswers((current) => ({
                  ...current,
                  [MVP_CATEGORIES[step][0]]: String(candidate.id),
                }))
              }
              votes={0}
              total={0}
            />
          ))
        ) : (
          <p className="muted">No eligible candidates for this award.</p>
        )}
      </div>
      <div className="mvp-wizard-actions">
        {step > 0 && (
          <button className="btn" onClick={() => setStep(step - 1)}>
            Back
          </button>
        )}
        <button
          className="btn primary"
          disabled={!answers[MVP_CATEGORIES[step][0]]}
          onClick={() => setStep(step + 1)}
        >
          {step === MVP_CATEGORIES.length - 1
            ? "Review votes"
            : "Next category"}
        </button>
      </div>
    </section>
  );
}

function Referee({ active, refresh }: { active: string; refresh: number }) {
  if (active === "messages") return <ChatPanel refresh={refresh} />;
  if (active === "contacts") return <ContactsPanel refresh={refresh} />;
  if (active === "mvp") return <MvpVoting refresh={refresh} />;
  return <RefereeMatches active={active} refresh={refresh} />;
}
function RefereeMatches({
  active,
  refresh,
}: {
  active: string;
  refresh: number;
}) {
  const matches = useData("/matches", refresh, true),
    teams = useData("/teams", refresh),
    [q, setQ] = useState("");
  const shown = useMemo(
    () =>
      matches.data.filter((m) =>
        `${teamName(teams.data, m.home_team_id)} ${teamName(teams.data, m.away_team_id)} ${m.court}`
          .toLowerCase()
          .includes(q.toLowerCase()),
      ),
    [matches.data, teams.data, q],
  );
  return (
    <section className="panel">
      <div className="panelhead">
        <h3>{active === "schedule" ? "Your schedule" : "Assigned matches"}</h3>
        <Badge>{shown.length} assigned</Badge>
      </div>
      <div className="filters">
        <Search />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search team or court"
        />
      </div>
      {shown.map((m) => (
        <MatchCard
          key={m.id}
          match={m}
          teams={teams.data}
          editable={false}
          onChanged={matches.load}
        />
      ))}
    </section>
  );
}
