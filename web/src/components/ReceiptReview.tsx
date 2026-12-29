import { useCallback, useEffect, useState } from "react";
import { useApp } from "../context";
import { useApi } from "../hooks";
import { api, fetchBlob, type OrderScan, type ScanLine, type ScanMenuItem, type ScanOrder } from "../lib/api";
import { Dialog } from "./PosDialogs";

const money = (cents: number | null | undefined) =>
  new Intl.NumberFormat("en-CA", { style: "currency", currency: "CAD", currencyDisplay: "narrowSymbol" }).format((cents ?? 0) / 100);
const dollars = (cents: number | null | undefined) => (cents == null ? "" : (cents / 100).toFixed(2));

type Saved = { added: number; updated: number; left_out: number; days: string[]; sales: string };

/** A dollar amount typed freely; it's turned into cents when the field is left. */
function MoneyInput({ cents, onChange, disabled, label, allowEmpty = false }: {
  cents: number | null; onChange: (c: number | null) => void; disabled?: boolean; label: string; allowEmpty?: boolean;
}) {
  const [text, setText] = useState(dollars(cents));
  useEffect(() => setText(dollars(cents)), [cents]);
  return (
    <input className="input num" inputMode="decimal" aria-label={label} disabled={disabled} value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        const t = text.replace(/[$,\s]/g, "");
        if (t === "" && allowEmpty) return onChange(null);
        const v = Math.round((Number(t) || 0) * 100);
        setText(dollars(v));
        if (v !== cents) onChange(v);
      }} />
  );
}

const itemsTotal = (o: ScanOrder) => o.lines.reduce((a, l) => a + (l.total_cents || 0), 0);
const expected = (o: ScanOrder) => itemsTotal(o) - (o.discount_cents || 0) + (o.tax_cents || 0);

function MatchNote({ line }: { line: ScanLine }) {
  if (!line.item_id) return <span className="match-state bad" title="Recorded under the receipt's name: it won't count towards a menu item's sales or stock"><span aria-hidden>✕</span> Not on menu</span>;
  const text = line.match === "exact" ? "Same name" : line.match?.startsWith("name ") ? `${line.match.slice(5)} match` : "Selected";
  return <span className="match-state ok"><span aria-hidden>✓</span> {text}</span>;
}

function OrderCard({ order, n, menu, editable, onChange }: {
  order: ScanOrder; n: number; menu: ScanMenuItem[]; editable: boolean; onChange: (o: ScanOrder) => void;
}) {
  const set = (patch: Partial<ScanOrder>) => onChange({ ...order, ...patch });
  const setLine = (i: number, patch: Partial<ScanLine>) =>
    set({ lines: order.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) });
  const off = !order.include;
  const total = order.total_cents ?? expected(order);
  const adds = Math.abs(expected(order) - total) <= 2;
  const title = [order.receipt_number && `Receipt ${order.receipt_number}`, order.pos_order_id && `Clover order ${order.pos_order_id}`]
    .filter(Boolean).join(" · ") || `Receipt ${n}`;
  return (
    <section className={`panel stack receipt-card ${off ? "is-off" : ""}`} style={{ gap: 12 }} aria-label={title}>
      <div className="spread">
        <div className="row" style={{ gap: 10 }}>
          {editable && (
            <label className="check" title={off ? "Left out: it won't be saved" : "It will be saved as an order"}>
              <input type="checkbox" checked={order.include} onChange={(e) => set({ include: e.target.checked })} />
              <span className="sr-only">Include this receipt</span>
            </label>
          )}
          <strong>{title}</strong>
          {order.existing && <span className="pill warn">Already in Pass</span>}
          {off && <span className="pill">Left out</span>}
        </div>
        <strong className="num">{money(total)}</strong>
      </div>
      {!off && (
        <>
          <div className="receipt-head">
            <label className="stack" style={{ gap: 4 }}><span className="small">Date</span>
              <input className="input" type="date" disabled={!editable} value={order.day ?? ""} onChange={(e) => set({ day: e.target.value || null })} />
            </label>
            <label className="stack" style={{ gap: 4 }}><span className="small">Time</span>
              <input className="input" type="time" disabled={!editable} value={order.time ?? ""} onChange={(e) => set({ time: e.target.value || null })} />
            </label>
            <label className="stack" style={{ gap: 4 }}><span className="small">Status</span>
              <select className="select" disabled={!editable} value={order.status} onChange={(e) => set({ status: e.target.value as ScanOrder["status"] })}>
                <option value="paid">Paid</option><option value="open">Not paid yet</option>
                <option value="refunded">Refunded</option><option value="void">Void</option>
              </select>
            </label>
            <label className="stack" style={{ gap: 4 }}><span className="small">Table</span>
              <input className="input" disabled={!editable} value={order.table ?? ""} onChange={(e) => set({ table: e.target.value || null })} />
            </label>
            <label className="stack" style={{ gap: 4 }}><span className="small">Staff</span>
              <input className="input" disabled={!editable} value={order.employee ?? ""} onChange={(e) => set({ employee: e.target.value || null })} />
            </label>
          </div>
          <div className="table-wrap">
            <table className="data receipt-lines">
              <thead>
                <tr><th>On the receipt</th><th>Menu item</th><th className="num">Qty</th><th className="num">Price</th><th className="num">Total</th>{editable && <th />}</tr>
              </thead>
              <tbody>
                {order.lines.map((l, i) => (
                  <tr key={i}>
                    <td><input className="input" aria-label="Name on the receipt" disabled={!editable} value={l.name} onChange={(e) => setLine(i, { name: e.target.value })} /></td>
                    <td>
                      <div className="stack" style={{ gap: 4 }}>
                        <select className="select" aria-label="Menu item" disabled={!editable} value={l.item_id ?? ""}
                          onChange={(e) => setLine(i, { item_id: e.target.value || null, match: e.target.value ? "selected" : null })}>
                          <option value="">Not on the menu</option>
                          {menu.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                        </select>
                        <MatchNote line={l} />
                      </div>
                    </td>
                    <td className="num"><input className="input num qty" aria-label="Quantity" inputMode="decimal" disabled={!editable} value={l.qty}
                      onChange={(e) => {
                        const qty = Number(e.target.value);
                        setLine(i, Number.isFinite(qty) && qty > 0 ? { qty, total_cents: Math.round(qty * l.unit_price_cents) } : { qty: qty || 0 });
                      }} /></td>
                    <td className="num"><MoneyInput label="Price" disabled={!editable} cents={l.unit_price_cents}
                      onChange={(c) => setLine(i, { unit_price_cents: c ?? 0, total_cents: Math.round((c ?? 0) * (l.qty || 1)) })} /></td>
                    <td className="num"><MoneyInput label="Line total" disabled={!editable} cents={l.total_cents} onChange={(c) => setLine(i, { total_cents: c ?? 0 })} /></td>
                    {editable && <td><button className="btn small" aria-label="Remove this line" onClick={() => set({ lines: order.lines.filter((_, j) => j !== i) })}>✕</button></td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {editable && (
            <button className="linkish small" style={{ alignSelf: "start" }}
              onClick={() => set({ lines: [...order.lines, { name: "", qty: 1, unit_price_cents: 0, total_cents: 0, item_id: null, match: null }] })}>
              + Add an item
            </button>
          )}
          <div className="receipt-totals">
            <label className="stack" style={{ gap: 4 }}><span className="small">Discount</span>
              <MoneyInput label="Discount" disabled={!editable} cents={order.discount_cents} onChange={(c) => set({ discount_cents: Math.abs(c ?? 0) })} /></label>
            <label className="stack" style={{ gap: 4 }}><span className="small">Tax</span>
              <MoneyInput label="Tax" disabled={!editable} cents={order.tax_cents} onChange={(c) => set({ tax_cents: c ?? 0 })} /></label>
            <label className="stack" style={{ gap: 4 }}><span className="small">Tip</span>
              <MoneyInput label="Tip" disabled={!editable} cents={order.tip_cents} onChange={(c) => set({ tip_cents: Math.abs(c ?? 0) })} /></label>
            <label className="stack" style={{ gap: 4 }}><span className="small">Total (with tax, before tip)</span>
              <MoneyInput label="Total" disabled={!editable} cents={total} onChange={(c) => set({ total_cents: c })} /></label>
          </div>
          {editable && !adds && order.lines.length > 0 && (
            <p className="small warn-text">
              Items {money(itemsTotal(order))}{order.discount_cents ? ` − discount ${money(order.discount_cents)}` : ""} + tax {money(order.tax_cents)} = {money(expected(order))}, not {money(total)}.{" "}
              <button className="linkish small" onClick={() => set({ total_cents: expected(order) })}>Use {money(expected(order))}</button>
            </p>
          )}
          {editable && order.warnings.filter((w) => !w.includes("receipt's total is")).length > 0 && (
            <ul className="receipt-warnings small">
              {order.warnings.filter((w) => !w.includes("receipt's total is")).map((w) => <li key={w}>{w}</li>)}
            </ul>
          )}
        </>
      )}
    </section>
  );
}

/** Check what was read off customer receipts, fix anything wrong, and save them as orders. */
export default function ReceiptReview({ scanId, onClose }: { scanId: string; onClose: () => void }) {
  const { location } = useApp();
  const base = `/locations/${location.id}/order-scans/${scanId}`;
  const [scan, setScan] = useState<OrderScan | null>(null);
  const [orders, setOrders] = useState<ScanOrder[]>([]);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [saved, setSaved] = useState<Saved | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [showPhoto, setShowPhoto] = useState(true);
  const menu = useApi<ScanMenuItem[]>(`/locations/${location.id}/order-scans/menu`);

  const load = useCallback(async () => {
    const s = await api<OrderScan>(base);
    setScan(s);
    setOrders(s.orders);
    setDirty(false);
  }, [base]);
  useEffect(() => { void load().catch((e) => setError(e instanceof Error ? e.message : "Couldn't load the scan.")); }, [load]);
  useEffect(() => {
    if (scan?.status !== "processing") return;
    const t = window.setTimeout(() => void load(), 3000);
    return () => window.clearTimeout(t);
  }, [scan, load]);
  useEffect(() => {
    let url: string | null = null;
    fetchBlob(`${base}/file`).then((b) => { url = URL.createObjectURL(b); setPreview(url); }).catch(() => setPreview(null));
    return () => { if (url) URL.revokeObjectURL(url); };
  }, [base]);

  async function save(): Promise<boolean> {
    setError("");
    try {
      // A line added but left without a name is dropped rather than refused.
      const clean = orders.map((o) => ({ ...o, lines: o.lines.filter((l) => l.name.trim()) }));
      const s = await api<OrderScan>(base, { method: "PUT", body: { orders: clean } });
      setScan(s);
      setOrders(s.orders);
      setDirty(false);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save.");
      return false;
    }
  }

  async function act(kind: "save" | "confirm" | "discard" | "retry") {
    setBusy(kind);
    try {
      if (kind === "save") { await save(); return; }
      if (kind === "confirm") {
        if (dirty && !(await save())) return;
        const r = await api<Saved & { scan: OrderScan }>(`${base}/confirm`, { method: "POST" });
        setScan(r.scan);
        setOrders(r.scan.orders);
        setSaved(r);
        return;
      }
      if (kind === "discard" && !window.confirm("Discard this scan? Nothing from it will be saved.")) return;
      const s = await api<OrderScan>(`${base}/${kind}`, { method: "POST" });
      if (kind === "discard") onClose();
      else { setScan(s); setOrders(s.orders); }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong.");
    } finally {
      setBusy("");
    }
  }

  const status = scan?.status;
  const editable = status === "review";
  const kept = orders.filter((o) => o.include);
  const keptTotal = kept.reduce((a, o) => a + (o.total_cents ?? expected(o)), 0);
  const title = status === "processing" ? "Reading the receipts…" : status === "confirmed" ? "Saved orders" : "Check the receipts";
  const days = saved?.days.map((d) => new Date(`${d}T12:00`).toLocaleDateString("en-CA", { month: "short", day: "numeric" })).join(", ");

  const footer = (
    <div className="spread" style={{ width: "100%" }}>
      <div className="row">
        {editable && <button className="btn" disabled={busy !== ""} onClick={() => void act("discard")}>Discard</button>}
      </div>
      <div className="row">
        {editable && dirty && <button className="btn" disabled={busy !== ""} onClick={() => void act("save")}>{busy === "save" ? "Saving…" : "Save and check again"}</button>}
        {editable && (
          <button className="btn primary" disabled={busy !== "" || kept.length === 0} onClick={() => void act("confirm")}>
            {busy === "confirm" ? "Saving…" : `Save ${kept.length} order${kept.length === 1 ? "" : "s"} · ${money(keptTotal)}`}
          </button>
        )}
        {status === "confirmed" && <button className="btn primary" onClick={onClose}>Done</button>}
      </div>
    </div>
  );

  return (
    <Dialog title={title} onClose={onClose} width="min(1180px, 100%)" footer={footer}>
      {!scan && !error && <p className="muted">Loading…</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {scan && (
        <div className={`inv-dialog ${showPhoto && preview ? "with-photo" : ""}`}>
          {showPhoto && preview && (
            <aside className="inv-photo">
              {scan.content_type === "application/pdf" ? (
                <object data={preview} type="application/pdf" aria-label="Receipts"><a href={preview} target="_blank" rel="noreferrer">Open the PDF</a></object>
              ) : (
                <a href={preview} target="_blank" rel="noreferrer" title="Open full size"><img src={preview} alt="Scanned receipts" /></a>
              )}
            </aside>
          )}
          <div className="stack inv-main">
            {preview && (
              <button className="linkish small" style={{ alignSelf: "start" }} onClick={() => setShowPhoto(!showPhoto)}>
                {showPhoto ? "Hide the photo" : "Show the photo"}
              </button>
            )}
            {status === "processing" && (
              <div className="inv-reading"><span className="spinner" aria-hidden /> Reading every receipt on the photo… this usually takes under a minute.</div>
            )}
            {status === "failed" && (
              <>
                <p className="error">{scan.error}</p>
                <div className="row">
                  <button className="btn primary small" disabled={busy !== ""} onClick={() => void act("retry")}>Try again</button>
                  <button className="btn small" disabled={busy !== ""} onClick={() => void act("discard")}>Discard</button>
                </div>
              </>
            )}
            {saved && (
              <div className="notice inv-done" role="status">
                <strong>Saved {saved.added + saved.updated} order{saved.added + saved.updated === 1 ? "" : "s"}: {saved.sales} in sales{days ? ` on ${days}` : ""}.</strong>
                {saved.updated > 0 && <span>{saved.updated} {saved.updated === 1 ? "was" : "were"} already in Pass and {saved.updated === 1 ? "was" : "were"} updated, not added twice.</span>}
                <span>They're in Orders, your sales reports and forecasts, and the dishes' ingredients came out of stock.</span>
              </div>
            )}
            {scan.warnings.map((w) => <p key={w} className="notice small">{w}</p>)}
            {editable && orders.length > 0 && (
              <p className="small muted">
                {orders.length} receipt{orders.length === 1 ? "" : "s"} found. Check each one against the photo: dates, items and totals. Untick a receipt to leave it out.
              </p>
            )}
            {(editable || status === "confirmed") && orders.map((o, i) => (
              <OrderCard key={o.key} order={o} n={i + 1} menu={menu.data ?? []} editable={editable}
                onChange={(next) => { setOrders(orders.map((x, j) => (j === i ? next : x))); setDirty(true); }} />
            ))}
            {editable && (
              <button className="btn small" style={{ alignSelf: "start" }} onClick={() => {
                const today = new Date().toLocaleDateString("en-CA");
                setOrders([...orders, { key: `m${Date.now()}`, include: true, receipt_number: null, pos_order_id: null, day: today, time: null,
                  table: null, employee: null, guests: null, payment: null, status: "paid", lines: [], subtotal_cents: null,
                  discount_cents: 0, tax_cents: 0, tip_cents: 0, total_cents: null, warnings: [], existing: null }]);
                setDirty(true);
              }}>+ Add a receipt by hand</button>
            )}
          </div>
        </div>
      )}
    </Dialog>
  );
}
