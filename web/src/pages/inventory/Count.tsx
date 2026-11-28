import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Dialog } from "../../components/PosDialogs";
import { useApp } from "../../context";
import { useApi } from "../../hooks";
import { api } from "../../lib/api";
import {
  draftKey, loadDraft, money, newClientId, qty, saveDraft, sendOrQueue, type Count, type OnHand, type StockItem,
} from "../../lib/inventory";

/** A count in progress on this phone. The system amounts are frozen when it starts; it survives a reload or a
 * walk-in with no signal, and is sent when it's submitted. */
type Draft = { client_id: string; area?: string; started_at: string; expected: Record<string, number | null>;
  counts: Record<string, string>; times?: Record<string, string> };  // times: when each item was counted

const showUnit = (u: string | null | undefined) => (u === "l" ? "L" : u || "each");

/** Count: start a count, type what's on the shelf for each inventory item, submit. Stock is updated straight
 * away; the owner is told when staff submit, and about any big difference. */
export default function CountPanel() {
  const { location } = useApp();
  const base = `/locations/${location.id}`;
  const onHand = useApi<OnHand>(`${base}/inventory/on-hand`);
  const history = useApi<{ counts: Count[] }>(`${base}/stock-counts?limit=20`);
  const key = draftKey(location.id, "count");
  const [draft, setDraftState] = useState<Draft | null>(() => loadDraft<Draft>(key));
  const [result, setResult] = useState<Count | "queued" | null>(null);
  const [params, setParams] = useSearchParams();
  const setDraft = (d: Draft | null) => { setDraftState(d); saveDraft(key, d); };

  const data = onHand.data;
  // Everything that's bought and kept in stock. Prep items aren't stocked on their own, so they're left off.
  const countable = useMemo(() => (data?.items ?? []).filter((i) => !i.is_prep).sort((a, b) => a.name.localeCompare(b.name)), [data]);
  const opened = params.get("count");
  const reviewing = opened ? history.data?.counts.find((c) => c.id === opened) ?? null : null;

  async function start() {
    // Freeze the amounts as they are right now (sales may have come in since this page was opened).
    let live: Record<string, number | null> = {};
    try {
      const fresh = await api<OnHand>(`${base}/inventory/on-hand`);
      live = Object.fromEntries(fresh.items.map((i) => [i.id, i.stock_qty]));
    } catch { /* offline: fall back to what's on screen */ }
    setResult(null);
    setDraft({ client_id: newClientId("count"), started_at: new Date().toISOString(),
      expected: Object.fromEntries(countable.map((i) => [i.id, i.id in live ? live[i.id] : i.stock_qty])), counts: {} });
  }

  if (onHand.error) return <p className="error">{onHand.error}</p>;
  if (!data) return <p className="muted">Loading…</p>;

  if (draft) {
    return (
      <CountSheet base={base} draft={draft} items={countable.filter((i) => i.id in draft.expected)} onChange={setDraft}
        onCancel={() => { if (window.confirm("Throw this count away? Nothing you've entered is kept.")) setDraft(null); }}
        onDone={(r) => { setDraft(null); setResult(r); void history.reload(); void onHand.reload(); }} />
    );
  }

  return (
    <div className="stack">
      {result === "queued" && (
        <p className="notice small">No connection: the count is saved on this phone and goes out as soon as you're back online.</p>
      )}
      {result && result !== "queued" && <CountResult count={result} manage={data.can_manage} />}

      <div className="panel spread">
        <div>
          <h2 style={{ margin: 0 }}>Count your stock</h2>
          <p className="small muted" style={{ margin: "4px 0 0" }}>Type what's on the shelf for each item, then submit: stock is updated straight away.</p>
        </div>
        <button className="btn primary" onClick={() => void start()} disabled={!countable.length}>Start count</button>
      </div>
      {!countable.length && <p className="small muted">Nothing to count yet: add items on the Inventory items tab.</p>}

      <div className="panel">
        <h2>Recent counts</h2>
        {(history.data?.counts ?? []).length === 0 ? <p className="small muted">No counts yet.</p> : (
          <div className="table-wrap">
            <table className="data small">
              <thead><tr><th>When</th><th>By</th><th className="num">Items</th><th className="num">Different</th>
                {data.can_manage && <th className="num">Difference</th>}<th /></tr></thead>
              <tbody>
                {history.data!.counts.map((c) => (
                  <tr key={c.id} className="clickable" onClick={() => setParams({ tab: "count", count: c.id })}>
                    <td>{new Date(c.counted_at).toLocaleDateString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</td>
                    <td>{c.counted_by ?? "–"}</td><td className="num">{c.items}</td><td className="num">{c.changed}</td>
                    {data.can_manage && <td className={`num ${c.variance_cents && c.variance_cents < 0 ? "error" : ""}`}>{money(c.variance_cents)}</td>}
                    <td>{c.big ? <span className="pill low">{c.big} big</span> : c.status === "submitted" ? <span className="pill warn">not applied</span> : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {reviewing && (
        <CountDialog base={base} count={reviewing} manage={data.can_manage} onClose={() => setParams({ tab: "count" })}
          onApplied={() => { void history.reload(); void onHand.reload(); }} />
      )}
    </div>
  );
}

function CountSheet({ base, draft, items, onChange, onCancel, onDone }: {
  base: string; draft: Draft; items: StockItem[]; onChange: (d: Draft) => void; onCancel: () => void;
  onDone: (r: Count | "queued") => void;
}) {
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const counted = items.filter((i) => (draft.counts[i.id] ?? "").trim() !== "").length;
  useEffect(() => setError(""), [search]);

  function setCount(id: string, value: string) {
    // When the number is typed is when the shelf was seen: changes before it are already in the number.
    onChange({ ...draft, counts: { ...draft.counts, [id]: value }, times: { ...(draft.times ?? {}), [id]: new Date().toISOString() } });
  }

  async function submit() {
    const lines = items.filter((i) => (draft.counts[i.id] ?? "").trim() !== "").map((i) => ({
      item_id: i.id, qty: Number(draft.counts[i.id]), expected: draft.expected[i.id] ?? null,
      counted_at: draft.times?.[i.id] ?? null }));
    if (!lines.length) return setError("Enter at least one amount.");
    if (lines.some((l) => Number.isNaN(l.qty) || l.qty < 0)) return setError("Amounts must be numbers, like 3.5.");
    const missing = items.length - lines.length;
    if (missing && !window.confirm(`${missing} item${missing === 1 ? " isn't" : "s aren't"} counted. Submit without ${missing === 1 ? "it" : "them"}? ${missing === 1 ? "It keeps its" : "They keep their"} current amount.`)) return;
    setBusy(true);
    setError("");
    try {
      const r = await sendOrQueue<Count>(`${base}/stock-counts`, {
        client_id: draft.client_id, storage_area_id: null, lines, started_at: draft.started_at,
        counted_at: new Date().toISOString() }, "Stock count");
      onDone(r ?? "queued");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't submit the count.");
      setBusy(false);
    }
  }

  const q = search.trim().toLowerCase();
  const shown = items.filter((i) => !q || i.name.toLowerCase().includes(q));
  return (
    <div className="stack inv-sheet">
      <div className="spread">
        <div>
          <h2 style={{ margin: 0 }}>Count</h2>
          <p className="small muted" style={{ margin: "4px 0 0" }}>Started {new Date(draft.started_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}. Part units are fine (3.5 lb, 0.4 of a bottle). Saved on this phone as you go.</p>
        </div>
        <button className="btn small danger" onClick={onCancel}>Cancel count</button>
      </div>
      <input className="input fb-search" style={{ maxWidth: 420 }} placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} />
      {error && <p className="small error">{error}</p>}
      <ol className="inv-sheet-list">
        {shown.map((i) => {
          const value = draft.counts[i.id] ?? "";
          return (
            <li key={i.id}>
              <div className="inv-sheet-name">
                <strong>{i.name}</strong>
                {i.category && <span className="small muted">{i.category}</span>}
              </div>
              <label className="inv-sheet-qty">
                <input className={`input ${value.trim() ? "done" : ""}`} inputMode="decimal" aria-label={`${i.name}, ${showUnit(i.unit)}`}
                  placeholder="Qty" value={value} onChange={(e) => setCount(i.id, e.target.value.replace(",", "."))} />
                <span className="small muted">{showUnit(i.unit)}</span>
              </label>
            </li>
          );
        })}
        {shown.length === 0 && <li className="muted small">No items match “{search}”.</li>}
      </ol>
      {/* Submit on the left: the assistant sits in the bottom-right corner. */}
      <div className="inv-sheet-foot" style={{ justifyContent: "flex-start" }}>
        <button className="btn primary" disabled={busy || !counted} onClick={() => void submit()}>{busy ? "Submitting…" : "Submit"}</button>
        <span className="small"><strong>{counted}</strong> of {items.length} counted</span>
      </div>
    </div>
  );
}

function CountLines({ count, manage }: { count: Count; manage: boolean }) {
  const lines = [...count.lines].sort((a, b) => Number(!!b.big) - Number(!!a.big) || Math.abs(b.value_cents ?? 0) - Math.abs(a.value_cents ?? 0));
  return (
    <div className="table-wrap">
      <table className="data small">
        <thead><tr><th>Item</th><th className="num">Pass had</th><th className="num">Counted</th><th className="num">Difference</th>{manage && <th className="num">$</th>}</tr></thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.item_id} className={l.big ? "inv-big" : ""}>
              <td>{l.name}{l.big && <span className="pill low" style={{ marginLeft: 6 }}>big difference</span>}</td>
              <td className="num">{l.expected == null ? "–" : qty(l.expected)} <span className="muted">{showUnit(l.unit)}</span></td>
              <td className="num">{qty(l.counted)}</td>
              <td className={`num ${l.delta < 0 ? "error" : ""}`}>{l.delta > 0 ? "+" : ""}{qty(l.delta)}</td>
              {manage && <td className={`num ${(l.value_cents ?? 0) < 0 ? "error" : ""}`}>{money(l.value_cents)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CountResult({ count, manage }: { count: Count; manage: boolean }) {
  return (
    <div className="panel stack" style={{ gap: 8 }}>
      <div className="spread">
        <h2 style={{ margin: 0 }}>Count submitted: stock updated</h2>
        {manage && <strong className={count.variance_cents && count.variance_cents < 0 ? "error" : ""}>{money(count.variance_cents)}</strong>}
      </div>
      <p className="small muted" style={{ margin: 0 }}>
        {count.changed} of {count.items} items differed from Pass{count.big ? `; ${count.big} big difference${count.big === 1 ? "" : "s"}, and the owner has been told` : ""}.
      </p>
      <CountLines count={count} manage={manage} />
    </div>
  );
}

function CountDialog({ base, count, manage, onClose, onApplied }: {
  base: string; count: Count; manage: boolean; onClose: () => void; onApplied: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // A count sent before counts applied straight away may still be waiting: a manager can apply it.
  async function apply() {
    setBusy(true);
    try {
      await api(`${base}/stock-counts/${count.id}/approve`, { method: "POST" });
      onApplied();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't apply it.");
      setBusy(false);
    }
  }
  return (
    <Dialog title="Count" onClose={onClose} width="min(720px, 100%)"
      footer={count.status === "submitted" && manage ? <button className="btn primary" style={{ marginLeft: "auto" }} disabled={busy} onClick={() => void apply()}>Apply to stock</button> : undefined}>
      <p className="small muted" style={{ margin: 0 }}>
        Counted by {count.counted_by ?? "someone"} on {new Date(count.counted_at).toLocaleString()}.
        {manage && <> Difference: <strong>{money(count.variance_cents)}</strong>.</>}
        {count.status === "submitted" ? " Not applied to stock yet." : count.status === "rejected" ? " Thrown away: stock didn't change." : ""}
      </p>
      <CountLines count={count} manage={manage} />
      {error && <p className="small error">{error}</p>}
    </Dialog>
  );
}
