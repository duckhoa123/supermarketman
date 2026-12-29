import { getToken } from "./auth";

// Trailing slashes are trimmed so "https://api.example.com/" works too (otherwise /me would become //me).
export const API_URL = ((import.meta.env.VITE_API_URL as string | undefined) || "http://localhost:8000")
  .trim()
  .replace(/\/+$/, "");

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function headers(json = true): Promise<Record<string, string>> {
  const h: Record<string, string> = {};
  const token = await getToken();
  if (token) h.Authorization = `Bearer ${token}`;
  if (json) h["Content-Type"] = "application/json";
  return h;
}

export async function api<T = unknown>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    method: init.method ?? "GET",
    headers: await headers(init.body !== undefined),
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const data = await res.json();
      if (typeof data.detail === "string") message = data.detail;
    } catch {
      /* not JSON */
    }
    throw new ApiError(res.status, message);
  }
  return (await res.json()) as T;
}

export type AgentKind = "restaurant_manager" | "customer" | "driver";

export type AgentProfile = {
  agent: AgentKind;
  label: string;
  display_name: string;
  avatar: { icon: string; color: string };
  tone: string;
  customised: boolean;
  ready?: boolean;
};

export type ChatEvent =
  | { type: "meta"; conversation_id: string; model: string; budget_limited: boolean; agent?: AgentKind }
  | { type: "text"; delta: string }
  | { type: "tool"; name: string }
  | { type: "action"; proposal: Proposal }
  | { type: "error"; message: string }
  | { type: "done"; model: string; cost_usd: number; proposals: Proposal[] };

export type Proposal = {
  kind:
    | "review_reply"
    | "low_stock_threshold"
    | "alert_rule"
    | "purchase_order"
    | "customer_order"
    | "booking"
    | "nutrition_goals"
    | "menu_items"
    | "menu_item_change"
    | "inventory_item"
    | "waste"
    | "table_booking"
    | "prep_list"
    | "invoice_scan"
    | "receipt_scan";
  label: string;
  /** Short facts shown on the card, one per line. */
  details?: string[];
  menu_items?: { name: string; price_cents: number; price: string; category: string | null }[];
  changes?: { name?: string; price_cents?: number; category?: string };
  /** Bodies for the endpoint each card calls when it's approved. */
  stock_item?: Record<string, unknown>;
  waste?: Record<string, unknown>;
  table_booking?: Record<string, unknown>;
  prep_list?: Record<string, unknown>;
  // invoice_scan / receipt_scan
  scan_id?: string;
  /** Nothing on it needs checking, so it can be saved from the card. */
  ready?: boolean;
  more_lines?: number;
  warnings?: string[];
  // purchase_order
  purchase_order_id?: string;
  supplier?: string;
  lines?: { name: string; qty: number; unit?: string | null; price?: string }[];
  // customer_order / booking
  restaurant_id?: string;
  restaurant?: string;
  fulfilment?: "pickup" | "delivery";
  items?: { item_id: string; qty: number }[];
  notes?: string | null;
  quote?: Quote;
  party_size?: number;
  starts_at?: string;
  // nutrition_goals
  goals?: Partial<Record<"calories" | "protein_g" | "carbs_g" | "fat_g", number>>;
  review_id?: string;
  reply_text?: string;
  item_id?: string;
  item_name?: string;
  threshold?: number;
  rule_kind?: string;
  channels?: string[];
  enabled?: boolean;
  params?: Record<string, unknown>;
};

/** A photo or PDF attached to a chat message. */
export type ChatPhoto = { id: string; content_type: string; name: string | null };

export type ChatBody = { message: string; photo_ids?: string[]; conversation_id?: string; deep?: boolean; lat?: number; lng?: number };

/** The chat endpoint for an agent: per restaurant for the Restaurant Manager, per person for the others. */
export function chatPath(agent: AgentKind, locationId?: string): string {
  return agent === "restaurant_manager" ? `/locations/${locationId}/chat` : `/agents/${agent}/chat`;
}

/** POST a chat message to the Restaurant Manager (kept for existing callers). */
export function streamChat(
  locationId: string,
  body: ChatBody,
  onEvent: (e: ChatEvent) => void,
  signal?: AbortSignal
): Promise<void> {
  return streamFrom(chatPath("restaurant_manager", locationId), body, onEvent, signal);
}

/** POST a chat message and call `onEvent` for each server-sent event as it arrives. */
export async function streamFrom(
  path: string,
  body: ChatBody,
  onEvent: (e: ChatEvent) => void,
  signal?: AbortSignal
): Promise<void> {
  const res = await fetch(`${API_URL}${path}`, {
    method: "POST",
    headers: await headers(),
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok || !res.body) {
    let message = `Request failed (${res.status})`;
    try {
      const data = await res.json();
      if (typeof data.detail === "string") message = data.detail;
    } catch {
      /* ignore */
    }
    throw new ApiError(res.status, message);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx = buffer.indexOf("\n\n");
    while (idx !== -1) {
      const chunk = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      for (const line of chunk.split("\n")) {
        if (line.startsWith("data: ")) onEvent(JSON.parse(line.slice(6)) as ChatEvent);
      }
      idx = buffer.indexOf("\n\n");
    }
  }
}

// --- Shapes returned by the API (only the fields the UI uses) ---------------------------------

export type Location = { id: string; name: string; timezone: string; currency: string; role?: "owner" | "manager" | "staff" | null };
export type Me = {
  id: string;
  email: string;
  name: string | null;
  phone: string | null;
  locations: Location[];
  channels: Record<"push" | "email" | "whatsapp" | "sms", boolean>;
  demo_available: boolean;
  agents: AgentProfile[];
  is_driver: boolean;
  is_fleet_admin: boolean;
};

export type Summary = {
  gross: string;
  gross_cents: number;
  orders: number;
  avg_ticket: string;
  note?: string;
  comparison?: { gross: string; gross_change_pct: number | null; orders_change_pct: number | null; mode: string };
};

export type InventoryItem = {
  id: string;
  name: string;
  category: string | null;
  stock_qty: number | null;
  unit: string | null;
  low_stock_threshold: number | null;
  low: boolean;
  price: string;
  price_cents: number;
  provider: string;
  supplier_id: string | null;
  reorder_qty: number | null;
};

export type ReviewRow = {
  id: string;
  source: string;
  rating: number;
  author: string | null;
  posted: string;
  text: string;
  replied: boolean;
  sentiment: string | null;
  topics: string[];
  suggested_reply: string | null;
};

export type Dashboard = {
  location: Location;
  as_of: string;
  summary: Summary;
  by_hour: { rows: { hour: string; gross_cents: number }[] };
  top_items: { rows: { name: string; revenue: string; qty: number }[] };
  low_stock: { items: InventoryItem[] };
  reviews: { average_rating: number | null; reviews: ReviewRow[] };
  trend_28d: { day: string; gross_cents: number }[];
};

export type AlertRow = { id: string; kind: string; title: string; body: string; created_at: string; read: boolean;
  data?: { link?: string } & Record<string, unknown> };
export type IntegrationRow = {
  provider: string;
  status: string;
  external_id: string | null;
  last_synced_at: string | null;
  last_error: string | null;
  choices: { name: string; title: string }[] | null;
};

// --- Ecosystem shapes ---------------------------------------------------------------------------

export type Quote = {
  lines: { item_id: string; name: string; qty: number; total_cents: number }[];
  subtotal: string;
  tax: string;
  delivery_fee: string;
  total: string;
  total_cents: number;
  distance_km: number | null;
  eta_minutes: number;
  nutrition: { calories: number; protein_g: number; carbs_g: number; fat_g: number; complete: boolean };
  tip_suggestions?: { pct: number; cents: number; label: string }[];
};

export type ForecastDay = {
  day: string;
  weekday: string;
  expected: string | null;
  expected_cents: number | null;
  low: string | null;
  high: string | null;
  holiday?: string;
  note?: string;
  factors: { name: string; effect_pct: number; source: string }[];
};

export type Forecast = {
  days: ForecastDay[];
  total_expected: string;
  weather_included: boolean;
  prep_list_tomorrow: { name: string; expected_qty: number }[];
  method: string;
};

export type Report = {
  kind: "day" | "week" | "month";
  from: string;
  to: string;
  text: string;
  labour: { hours: number; cost: string; labour_pct_of_sales: number | null; note: string | null };
  food_cost: { food_cost_pct: number | null };
};

export type Supplier = {
  id: string; name: string; email: string | null; phone: string | null; notes: string | null;
  /** For restock alerts: weekdays they deliver (0 = Monday), the time orders must be in, and how many days before. */
  delivery_days?: number[]; order_cutoff?: string | null; order_lead_days?: number; schedule?: string | null;
};

export type PurchaseOrder = {
  id: string;
  supplier_id: string | null;
  supplier: string | null;
  status: "draft" | "approved" | "sent" | "received" | "cancelled";
  lines: { item_id?: string; name: string; qty: number; unit?: string | null }[];
  note: string | null;
  created_at: string | null;
  sent_at: string | null;
  send_error: string | null;
  delivery_date: string | null;
  message: string | null;
  sent_via: "email" | "sms" | "manual" | null;
};

export type OrderMessage = {
  subject: string;
  body: string;
  delivery_date: string;
  to_email: string | null;
  to_phone: string | null;
  ready: { email: boolean; sms: boolean };
};

export type OrderTemplate = {
  template: string;
  default: string;
  is_default: boolean;
  placeholders: { key: string; label: string }[];
};

export type BookingRow = {
  id: string;
  name: string;
  phone: string | null;
  party_size: number;
  starts_at: string;
  local_time: string;
  status: string;
  source: string;
  notes: string | null;
  restaurant?: string;
};

export type GuestRow = {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  visits: number;
  total_spend: string;
  last_visit: string | null;
  marketing_consent: boolean;
  notes: string | null;
};

export type AppOrder = {
  id: string;
  location_id: string;
  fulfilment: "pickup" | "delivery";
  status: string;
  lines: { item_id: string; name: string; qty: number }[];
  subtotal: string;
  tax: string;
  delivery_fee: string;
  tip: string;
  total: string;
  payment_status: string;
  placed_at: string;
  eta_at: string | null;
  notes: string | null;
  restaurant?: string;
  platform_fee?: string;
  pos_order_id?: string | null;
  pos_error?: string | null;
  delivery_address?: string | null;
  delivery?: { status: string; driver_assigned: boolean; eta_at: string | null };
  tip_suggestions?: { pct: number; cents: number; label: string }[];
};

export type RestaurantHit = {
  id: string;
  name: string;
  cuisine: string | null;
  address: string | null;
  distance_km: number | null;
  open_now: boolean | null;
  rating: number | null;
  pickup: boolean;
  delivery: boolean;
  bookings: boolean;
  matching_items: { id: string; name: string; price: string; calories: number | null }[];
};

export type MenuItem = {
  id: string;
  name: string;
  category: string | null;
  description: string | null;
  price: string;
  price_cents: number;
  sold_out: boolean;
  tags: string[];
  nutrition: { calories: number | null; protein_g: number | null; carbs_g: number | null; fat_g: number | null };
};

export type Menu = {
  restaurant: {
    id: string;
    name: string;
    cuisine: string | null;
    address: string | null;
    pickup: boolean;
    delivery: boolean;
    bookings: boolean;
  };
  items: MenuItem[];
};

export type CustomerProfile = {
  home_address: string | null;
  home_lat: number | null;
  home_lng: number | null;
  diet_tags: string[];
  goals: Record<"calories" | "protein_g" | "carbs_g" | "fat_g", number | null>;
};

export type NutritionDay = {
  day: string;
  totals: Record<"calories" | "protein_g" | "carbs_g" | "fat_g", number>;
  goals: Record<"calories" | "protein_g" | "carbs_g" | "fat_g", number | null>;
  remaining: Record<"calories" | "protein_g" | "carbs_g" | "fat_g", number | null>;
  entries: { id: string; name: string; source: string; calories: number | null }[];
};

export type DeliveryJob = {
  id: string;
  status: "assigned" | "picked_up";
  restaurant: string | null;
  pickup: { address: string | null; lat: number; lng: number };
  dropoff: { address: string | null; lat: number; lng: number };
  customer_name: string | null;
  notes: string | null;
  items: number | null;
  distance_km: number;
  eta_at: string | null;
  tip: string;
  navigate_url: string;
};

export type DriverStats = {
  hours: number;
  deliveries: number;
  deliveries_per_hour: number | null;
  on_time_pct: number | null;
  km: number;
  wages: string;
  tips: string;
  earnings: string;
  earnings_cents: number;
};

export type DriverMe = {
  driver: {
    id: string;
    name: string;
    role: "driver" | "dispatcher";
    vehicle: string;
    status: "off" | "on_shift" | "on_call";
    hourly_wage: string;
    weekly_goal_cents: number | null;
  };
  shift: { started_at: string } | null;
  today: DriverStats;
  this_week: DriverStats;
  goal_progress_pct: number | null;
  deliveries: DeliveryJob[];
};

export type PersonalAlert = { id: string; kind: string; title: string; body: string; created_at: string; read: boolean };

// --- Receiving ---------------------------------------------------------------------------------

export type DraftLine = {
  description: string; // as printed on the invoice
  name?: string | null; // what it's called in inventory: no item code, size or translation
  sku?: string | null;
  /** The pack: one invoice unit holds pack_count × each_qty each_unit (40 × 400 g). */
  pack_count?: number | null;
  each_qty?: number | null;
  each_unit?: string | null;
  each_name?: string | null;
  stock_unit?: string | null; // what a new item is counted in
  pack_auto?: boolean; // pack_size was worked out from the pack, not typed
  item_name?: string | null; // the inventory item it's matched to
  manual?: boolean; // added by hand on the review, not read off the invoice
  new_name?: string | null; // the name typed for a new inventory item
  pack_manual?: boolean; // pack_size was typed, not worked out
  qty: number;
  unit?: string | null;
  unit_price_cents: number;
  line_total_cents: number;
  kind: "item" | "fee" | "credit";
  item_id: string | null;
  pack_size: number;
  match: string | null;
  create_item?: boolean;
  received_qty?: number | null;
  issue?: "short" | "damaged" | "wrong" | null;
  last_price_cents?: number | null;
  last_received_on?: string | null;
  change_pct?: number | null;
};

/** A customer receipt line read off a scan, matched to a menu item when it can be. */
export type ScanLine = {
  name: string; qty: number; unit_price_cents: number; total_cents: number;
  item_id: string | null; match: string | null;
};

/** One customer order read off a receipt, as checked before it's saved. */
export type ScanOrder = {
  key: string; include: boolean; receipt_number: string | null; pos_order_id: string | null;
  day: string | null; time: string | null; table: string | null; employee: string | null; guests: number | null;
  payment: string | null; status: "paid" | "open" | "refunded" | "void"; lines: ScanLine[];
  subtotal_cents: number | null; discount_cents: number; tax_cents: number; tip_cents: number; total_cents: number | null;
  warnings: string[]; existing: string | null;
};

/** A photo or PDF of customer receipts, scanned while the POS can't send orders. */
export type OrderScan = {
  id: string; status: "processing" | "review" | "confirmed" | "failed" | "discarded";
  file_name: string | null; content_type: string | null; created_at: string | null; confirmed_at: string | null;
  orders: ScanOrder[]; warnings: string[]; error: string | null; order_ids: string[];
  order_count: number; total_cents: number; total: string;
};

export type ScanMenuItem = { id: string; name: string; category: string | null; price_cents: number };

export type InvoiceScan = {
  id: string;
  status: "processing" | "review" | "confirmed" | "failed" | "discarded";
  file_name: string | null;
  content_type: string | null;
  supplier_id: string | null;
  supplier_name: string | null;
  invoice_number: string | null;
  invoice_date: string | null;
  subtotal_cents: number | null;
  tax_cents: number | null;
  total_cents: number | null;
  lines_total: string;
  lines: DraftLine[];
  warnings: string[];
  error: string | null;
  created_at: string | null;
  confirmed_at: string | null;
};

export type LogLine = {
  id: string;
  received_qty?: number | null;
  issue?: "short" | "damaged" | "wrong" | null;
  credit_status?: "open" | "resolved" | null;
  credit_cents?: number | null;
  received_on: string;
  supplier: string | null;
  invoice_number: string | null;
  description: string;
  kind: string;
  item: string | null;
  qty: number;
  unit: string | null;
  unit_price: string;
  line_total: string;
  line_total_cents: number;
  pack_size: number;
  stock_added: number | null;
  previous_unit_price: string | null;
  price_change_pct: number | null;
};

/** Upload a file (multipart) to the API with the signed-in user's token. */
export async function uploadFile<T>(path: string, file: Blob, name: string, fields: Record<string, string> = {}): Promise<T> {
  const token = await getToken();
  const form = new FormData();
  form.append("file", file, name);
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  const res = await fetch(`${API_URL}${path}`, {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  if (!res.ok) {
    let message = `Upload failed (${res.status})`;
    try {
      const data = await res.json();
      if (typeof data.detail === "string") message = data.detail;
    } catch {
      /* not JSON */
    }
    throw new ApiError(res.status, message);
  }
  return (await res.json()) as T;
}

/** Fetch a protected file (invoice image, CSV) as a Blob. */
export async function fetchBlob(path: string): Promise<Blob> {
  const token = await getToken();
  const res = await fetch(`${API_URL}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!res.ok) throw new ApiError(res.status, res.status === 410 ? "The image is no longer stored." : `Request failed (${res.status})`);
  return res.blob();
}

// --- Website builder -----------------------------------------------------------------------------

export type SiteSection = { id: string; type: string; visible: boolean; props: Record<string, unknown> };
export type SiteTheme = {
  accent: string; background: string; text: string; dark: string;
  heading_font: string; body_font: string; script_font: string; corners: string; eyebrow: string;
};
export type SiteContent = {
  template: string;
  theme: SiteTheme;
  layout: Record<string, unknown>;
  seo: SiteSeo;
  links: { instagram: string; facebook: string; tiktok: string };
  sections: SiteSection[];
  /** The separate menu page: how it looks only. Dishes and prices always come from the POS. */
  menu_page?: Record<string, unknown>;
};
/** Search settings. Title and description are on every site; the rest is used on the SEO plan. */
export type SiteSeo = {
  title: string;
  description: string;
  keywords: string[];
  share_image: string | null;
  index: boolean;
  price_range: "" | "$" | "$$" | "$$$" | "$$$$";
  area: string;
  alts: Record<string, string>;
  google_verify: string;
  bing_verify: string;
  ga_id: string;
};
export type SeoCheck = {
  id: string; label: string; status: "good" | "warn" | "bad"; detail: string; fix: string | null; weight: number; pro: boolean;
};
export type SeoPhoto = { id: string; url: string; where: string; auto_alt: string; alt: string; needs_alt: boolean; size: number | null };
export type SeoOverview = {
  plan: {
    active: boolean; status: "off" | "test" | "active" | "canceling"; since: string | null; ends_at: string | null;
    price: string; billing: "test" | "stripe"; features: { id: string; title: string; text: string }[];
  };
  score: number;
  checks: SeoCheck[];
  keywords: { phrase: string; title: boolean; description: boolean; headline: boolean; page: boolean }[];
  photos: SeoPhoto[];
  city: string;
  cuisine: string | null;
  name: string;
  urls: Record<"page" | "sitemap" | "robots" | "rich_results" | "pagespeed" | "search_console" | "bing" | "business_profile" | "analytics", string>;
  structured_data: Record<string, unknown>;
  indexnow: { pinged_at: string | null; result: string | null };
  share_image: string | null;
};
export type SiteState = {
  id: string;
  slug: string;
  custom_domain: string | null;
  url: string;
  draft: SiteContent;
  is_published: boolean;
  has_unpublished_changes: boolean;
  published_at: string | null;
};
/** A form field declared by the server (see site_templates.py). */
export type SiteField = {
  name: string;
  kind: "text" | "bool" | "image" | "images" | "choice" | "int" | "icon" | "categories" | "dish" | "items";
  label: string;
  default: unknown;
  limit?: number;
  long?: boolean;
  placeholder?: string;
  options?: { value: string; label: string }[];
  min?: number;
  max?: number;
  fields?: SiteField[];
  add_label?: string;
};
export type SiteTemplate = {
  id: string; label: string; description: string; group: "photo" | "simple"; best_for: string;
  theme: SiteTheme; layout: Record<string, unknown>;
};
export type SiteEditor = SiteState & {
  templates: SiteTemplate[];
  sections: { type: string; label: string; icon: string; help: string; ai: boolean; fields: SiteField[] }[];
  layout_fields: SiteField[];
  menu_page_fields: SiteField[];
  theme_fields: SiteField[];
  fonts: string[];
  script_fonts: string[];
  icons: { key: string; label: string; paths: string[] }[];
  images: { id: string; url: string }[];
  menu_items: { id: string; name: string; category: string; price: string }[];
};
