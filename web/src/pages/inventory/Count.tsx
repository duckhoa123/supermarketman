import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Dialog } from "../../components/PosDialogs";
import { useApp } from "../../context";
import { useApi } from "../../hooks";
import { api } from "../../lib/api";
import {
  draftKey, loadDraft, money, newClientId, qty, saveDraft, sendOrQueue, type Count, type CountLine, type OnHand, type StockItem,
} from "../../lib/inventory";

/** A count in progress on this phone. The system amounts are frozen when it starts; it survives a reload or a
 * walk-in with no signal, and is sent when it's submitted. */
type Draft = { client_id: string; area?: string; started_at: string; expected: Record<string, number | null>;
  counts: Record<string, string>; matched?: Record<string, boolean>;  // matched: ticked, the shelf matches Pass
  times?: Record<string, string> };  // times: when each item was ticked or counted

const showUnit = (u: string | null | undefined) => (u === "l" ? "L" : u || "each");
const when = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** Count: start a count, type what's on the shelf for each inventory item, and send it. Staff send it to the owner to
 * approve, and stock changes once it's approved; an owner's or manager's own count applies at once. */
export default function CountPanel() {
  const { location } = useApp();
  const base = `/locations/${location.id}`;
  const onHand = useApi<OnHand>(`${base}/inventory/on-hand`);
  const history = useApi<{ counts: Count[]; can_approve: boolean }>(`${base}/stock-counts?limit=20`);
  const owner = !!history.data?.can_approve;  // only the owner approves counts, their own included
  const key = draftKey(location.id, "count");
  const [draft, setDraftState] = useState<Draft | null>(() => loadDraft<Draft>(key));
  const [result, setResult] = useState<Count | "queued" | null>(null);
  const [params, setParams] = useSearchParams();
  const setDraft = (d: Draft | null) => { setDraftState(d); saveDraft(key, d); };

  const data = onHand.data;
  // Everything that's bought and kept in stock. Prep items aren't stocked on their own, so they're left off.
  const countable = useMemo(() => (data?.items ?? []).filter((i) => !i.is_prep).sort((a, b) => a.name.localeCompare(b.name)), [data]);
  const opened = params.get("count");
  const waiting = (history.data?.counts ?? []).filter((c) => c.status === "submitted");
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
      <CountSheet base={base} draft={draft} items={countable.filter((i) => i.id in draft.expected)} owner={owner} onChange={setDraft}
        onCancel={() => { if (window.confirm("Throw this count away? Nothing you've entered is kept.")) setDraft(null); }}
        onDone={(r) => {
          setDraft(null);
          void history.reload();
          void onHand.reload();
          // The owner's own count opens straight into review; anyone else sees it went to the owner.
          if (owner && r !== "queued" && r.status === "submitted") { setResult(null); setParams({ tab: "count", count: r.id }); } else setResult(r);
        }} />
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
          <p className="small muted" style={{ margin: "4px 0 0" }}>
            {owner ? "Tick what matches Pass and type the real amount for what doesn't, then approve each item that doesn't match."
              : "Tick what matches Pass and type the real amount for what doesn't, then send it to the owner to approve."}
          </p>
        </div>
        <button className="btn primary" onClick={() => void start()} disabled={!countable.length}>Start count</button>
      </div>
      {!countable.length && <p className="small muted">Nothing to count yet: add items on the Inventory items tab.</p>}

      {owner && waiting.length > 0 && (
        <div className="panel">
          <h2>Waiting for your approval</h2>
          <ul className="pl-lists">
            {waiting.map((c) => (
              <li key={c.id}>
                <button className="pl-list-row" style={{ gridTemplateColumns: "minmax(0, 1fr) auto auto" }} onClick={() => setParams({ tab: "count", count: c.id })}>
                  <span className="pl-list-main">
                    <strong>{c.counted_by ?? "Someone"}'s count</strong>
                    <span className="small muted">{when(c.counted_at)} · {c.items} items · {c.waiting ?? c.changed} to approve{c.big ? ` · ${c.big} big` : ""}</span>
                  </span>
                  <strong className={c.variance_cents && c.variance_cents < 0 ? "error" : ""}>{money(c.variance_cents)}</strong>
                  <span className="btn small primary">Review</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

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
                    <td>{when(c.counted_at)}</td>
                    <td>{c.counted_by ?? "–"}</td><td className="num">{c.items}</td><td className="num">{c.changed}</td>
                    {data.can_manage && <td className={`num ${c.variance_cents && c.variance_cents < 0 ? "error" : ""}`}>{money(c.variance_cents)}</td>}
                    <td className="nowrap">
                      {c.status === "submitted" ? <span className="pill warn">Waiting for approval</span>
                        : c.status === "rejected" ? <span className="pill">Recount asked</span> : <span className="pill good">Approved</span>}
                      {c.big ? <span className="pill low" style={{ marginLeft: 6 }}>{c.big} big</span> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {reviewing && (
        <CountDialog base={base} count={reviewing} manage={data.can_manage} owner={owner} onClose={() => setParams({ tab: "count" })}
          onApplied={() => { void history.reload(); void onHand.reload(); }} />
      )}
    </div>
  );
}

function CountSheet({ base, draft, items, owner, onChange, onCancel, onDone }: {
  base: string; draft: Draft; items: StockItem[]; owner: boolean; onChange: (d: Draft) => void; onCancel: () => void;
  onDone: (r: Count | "queued") => void;
}) {
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const matched = draft.matched ?? {};
  const typed = (id: string) => (draft.counts[id] ?? "").trim() !== "";
  const checked = items.filter((i) => matched[i.id] || typed(i.id)).length;
  useEffect(() => setError(""), [search]);

  // When an item is ticked or its number typed is when the shelf was seen: changes before it are already in it.
  const stamp = () => ({ ...(draft.times ?? {}) });
  function setCount(id: string, value: string) {
    onChange({ ...draft, counts: { ...draft.counts, [id]: value }, matched: { ...matched, [id]: false },
      times: { ...stamp(), [id]: new Date().toISOString() } });
  }
  function setMatched(id: string, on: boolean) {
    onChange({ ...draft, matched: { ...matched, [id]: on }, counts: on ? { ...draft.counts, [id]: "" } : draft.counts,
      times: { ...stamp(), [id]: new Date().toISOString() } });
  }

  async function submit() {
    const lines = items.filter((i) => matched[i.id] || typed(i.id)).map((i) => matched[i.id]
      ? { item_id: i.id, matched: true, expected: draft.expected[i.id] ?? null, counted_at: draft.times?.[i.id] ?? null }
      : { item_id: i.id, qty: Number(draft.counts[i.id]), expected: draft.expected[i.id] ?? null, counted_at: draft.times?.[i.id] ?? null });
    if (!lines.length) return setError("Tick or count at least one item.");
    if (lines.some((l) => "qty" in l && (Number.isNaN(l.qty) || (l.qty ?? 0) < 0))) return setError("Amounts must be numbers, like 3.5.");
    const missing = items.length - lines.length;
    if (missing && !window.confirm(`${missing} item${missing === 1 ? " isn't" : "s aren't"} checked. Send without ${missing === 1 ? "it" : "them"}? ${missing === 1 ? "It keeps its" : "They keep their"} current amount.`)) return;
    setBusy(true);
    setError("");
    try {
      const r = await sendOrQueue<Count>(`${base}/stock-counts`, {
        client_id: draft.client_id, storage_area_id: null, lines, started_at: draft.started_at,
        counted_at: new Date().toISOString() }, "Stock count");
      onDone(r ?? "queued");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't send the count.");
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
          <p className="small muted" style={{ margin: "4px 0 0" }}>Tick Match where the shelf matches the current quantity. Only where it doesn't, type the real amount (part units are fine: 3.5 lb). Saved on this phone as you go.</p>
        </div>
        <button className="btn small danger" onClick={onCancel}>Cancel count</button>
      </div>
      <input className="input fb-search" style={{ maxWidth: 420 }} placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} />
      {error && <p className="small error">{error}</p>}
      <div className="ct-table-wrap">
        <table className="ct-table">
          <thead>
            <tr>
              <th>Item</th>
              <th className="num">Current<span className="ct-long"> quantity</span></th>
              <th className="num">
                <span className="tip tip-left" tabIndex={0} data-tip="Optional: only if the shelf doesn't match the current quantity. Type what's really there.">Mismatch<span className="ct-long">ed quantity</span> <span className="ct-q" aria-hidden>?</span></span>
              </th>
              <th className="ct-match-col">Match</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((i) => {
              const value = draft.counts[i.id] ?? "";
              const exp = draft.expected[i.id];
              const on = !!matched[i.id];
              return (
                <tr key={i.id} className={on ? "is-matched" : value.trim() ? "is-typed" : ""}>
                  <td><strong>{i.name}</strong></td>
                  <td className="num nowrap">{exp == null ? <span className="muted small">none yet</span> : <>{qty(exp)} <span className="muted">{showUnit(i.unit)}</span></>}</td>
                  <td className="num">
                    <span className="ct-qty">
                      <input className={`input ${value.trim() ? "done" : ""}`} inputMode="decimal" placeholder="?" value={value} disabled={on}
                        aria-label={`${i.name}: real amount if it doesn't match, in ${showUnit(i.unit)}`}
                        onChange={(e) => setCount(i.id, e.target.value.replace(",", "."))} />
                      <span className="small muted">{showUnit(i.unit)}</span>
                    </span>
                  </td>
                  <td className="ct-match-col">
                    <input type="checkbox" className="ct-check" checked={on} disabled={exp == null}
                      title={exp == null ? "No current quantity yet: type what you count" : "The shelf matches the current quantity"}
                      aria-label={`${i.name} matches`} onChange={(e) => setMatched(i.id, e.target.checked)} />
                  </td>
                </tr>
              );
            })}
            {shown.length === 0 && <tr><td colSpan={4} className="muted small">No items match “{search}”.</td></tr>}
          </tbody>
        </table>
      </div>
      {/* The main button sits on the left: the assistant is in the bottom-right corner. */}
      <div className="inv-sheet-foot" style={{ justifyContent: "flex-start" }}>
        <button className="btn primary" disabled={busy || !checked} onClick={() => void submit()}>{busy ? "Sending…" : owner ? "Review and approve" : "Send for approval"}</button>
        <span className="small"><strong>{checked}</strong> of {items.length} checked</span>
      </div>
    </div>
  );
}

const waitingLine = (l: CountLine, status: Count["status"]) =>
  status === "submitted" && !l.matched && !l.decision && (l.expected == null || Math.abs(l.delta) > 1e-9);

function CountLines({ count, manage, onApprove, onKeep, busy }: {
  count: Count; manage: boolean; onApprove?: (l: CountLine) => void; onKeep?: (l: CountLine) => void; busy?: boolean;
}) {
  // What needs a decision first, then the decided ones, then what matched.
  const rank = (l: CountLine) => (waitingLine(l, count.status) ? 0 : l.matched || Math.abs(l.delta) <= 1e-9 ? 2 : 1);
  const lines = [...count.lines].sort((a, b) => rank(a) - rank(b) || Number(!!b.big) - Number(!!a.big)
    || Math.abs(b.value_cents ?? 0) - Math.abs(a.value_cents ?? 0));
  return (
    <div className="table-wrap">
      <table className="data small ct-report">
        <thead><tr><th>Item</th><th className="num">Pass had</th><th className="num">Counted</th><th className="num">Difference</th>
          {manage && <th className="num">$</th>}<th /></tr></thead>
        <tbody>
          {lines.map((l) => {
            const waiting = waitingLine(l, count.status);
            const same = l.matched || (l.expected != null && Math.abs(l.delta) <= 1e-9);
            return (
              <tr key={l.item_id} className={waiting && l.big ? "inv-big" : ""}>
                <td>{l.name}{waiting && l.big && <span className="pill low" style={{ marginLeft: 6 }}>big difference</span>}</td>
                <td className="num">{l.expected == null ? "–" : qty(l.expected)} <span className="muted">{showUnit(l.unit)}</span></td>
                <td className="num">{same ? <span className="muted">same</span> : qty(l.counted)}</td>
                <td className={`num ${l.delta < 0 ? "error" : ""}`}>{same ? "" : `${l.delta > 0 ? "+" : ""}${qty(l.delta)}`}</td>
                {manage && <td className={`num ${(l.value_cents ?? 0) < 0 ? "error" : ""}`}>{same ? "" : money(l.value_cents)}</td>}
                <td className="nowrap ct-act">
                  {same ? <span className="pill good">✓ Matches</span>
                    : l.decision === "approved" || (count.status === "approved" && !l.decision) ? <span className="pill good">Approved</span>
                    : l.decision === "kept" ? <span className="pill">Kept {l.expected == null ? "" : `${qty(l.expected)} ${showUnit(l.unit)}`}</span>
                    : count.status === "rejected" ? <span className="pill">Recount</span>
                    : onApprove && onKeep ? (
                      <span className="row" style={{ gap: 6, justifyContent: "flex-end" }}>
                        <button className="btn small" disabled={busy} onClick={() => onKeep(l)} title="Leave stock at what Pass has">Keep</button>
                        <button className="btn small primary" disabled={busy} onClick={() => onApprove(l)}>Approve</button>
                      </span>
                    ) : <span className="pill warn">Waiting</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function CountResult({ count, manage }: { count: Count; manage: boolean }) {
  return (
    <div className="panel stack" style={{ gap: 8 }}>
      <div className="spread">
        <h2 style={{ margin: 0 }}>{count.status === "submitted" ? "Sent to the owner for approval" : "Everything matches: nothing to change"}</h2>
        {manage && <strong className={count.variance_cents && count.variance_cents < 0 ? "error" : ""}>{money(count.variance_cents)}</strong>}
      </div>
      <p className="small muted" style={{ margin: 0 }}>
        {count.items - count.changed} of {count.items} match what Pass has{count.changed ? `; ${count.changed} don't${count.big ? `, ${count.big} by a lot` : ""}` : ""}.
        {count.status === "submitted" ? " The owner approves each one that doesn't match; you'll get a notification." : ""}
      </p>
      <CountLines count={count} manage={manage} />
    </div>
  );
}

function CountDialog({ base, count: first, manage, owner, onClose, onApplied }: {
  base: string; count: Count; manage: boolean; owner: boolean; onClose: () => void; onApplied: () => void;
}) {
  const [count, setCount] = useState(first);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [recount, setRecount] = useState(false);
  const [note, setNote] = useState("");
  const [confirm, setConfirm] = useState<CountLine | null>(null);
  const pending = count.status === "submitted" && owner;
  const decided = count.lines.some((l) => l.decision);
  const waiting = count.lines.filter((l) => waitingLine(l, count.status)).length;

  async function decideLine(l: CountLine, approve: boolean) {
    setBusy(true);
    setError("");
    try {
      setCount(await api<Count>(`${base}/stock-counts/${count.id}/lines/${l.item_id}`, { method: "POST", body: { approve } }));
      setConfirm(null);
      onApplied();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save that.");
    }
    setBusy(false);
  }
  async function askRecount() {
    setBusy(true);
    try {
      await api(`${base}/stock-counts/${count.id}/reject`, { method: "POST", body: { note } });
      onApplied();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save that.");
      setBusy(false);
    }
  }
  return (
    <Dialog title={`${count.counted_by ?? "Someone"}'s count`} onClose={onClose} width="min(820px, 100%)"
      footer={pending && !decided ? (
        <div className="row" style={{ width: "100%" }}>
          {recount ? (
            <>
              <button className="btn" onClick={() => setRecount(false)} disabled={busy}>Back</button>
              <span style={{ flex: 1 }} />
              <button className="btn primary" disabled={busy} onClick={() => void askRecount()}>Ask to count again</button>
            </>
          ) : <button className="btn" onClick={() => setRecount(true)} disabled={busy}>Ask to count again</button>}
        </div>
      ) : undefined}>
      <p className="small muted" style={{ margin: 0 }}>
        Counted on {new Date(count.counted_at).toLocaleString()}.
        {manage && <> Difference: <strong>{money(count.variance_cents)}</strong>.</>}
        {count.status === "submitted"
          ? owner ? ` ${waiting} item${waiting === 1 ? "" : "s"} to decide: Approve sets stock to what was counted; Keep leaves what Pass has.` : " Waiting for the owner to approve it."
          : count.status === "rejected" ? " A recount was asked for: stock didn't change." : count.approved_by ? ` Done by ${count.approved_by}.` : ""}
      </p>
      {recount ? (
        <label className="ed-field"><span>Note for {count.counted_by ?? "them"} (optional)</span>
          <textarea className="input" rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Check the top shelf in the walk-in" /></label>
      ) : <CountLines count={count} manage={manage} busy={busy} onApprove={pending ? setConfirm : undefined} onKeep={pending ? (l) => void decideLine(l, false) : undefined} />}
      {error && <p className="small error">{error}</p>}
      {confirm && (
        <Dialog title={`Override ${confirm.name}?`} onClose={() => setConfirm(null)} narrow
          footer={<div className="row" style={{ width: "100%" }}>
            <span style={{ flex: 1 }} />
            <button className="btn" onClick={() => setConfirm(null)} disabled={busy}>Cancel</button>
            <button className="btn primary" onClick={() => void decideLine(confirm, true)} disabled={busy}>{busy ? "Saving…" : "Override quantity"}</button>
          </div>}>
          <p style={{ margin: 0 }}>
            {confirm.expected == null ? <>Pass has no amount for {confirm.name} yet. </> : <>Pass has <strong>{qty(confirm.expected)} {showUnit(confirm.unit)}</strong>. </>}
            {count.counted_by ?? "Staff"} counted <strong>{qty(confirm.counted)} {showUnit(confirm.unit)}</strong>.
          </p>
          <p className="small muted" style={{ margin: 0 }}>
            Stock will be set to what was counted{confirm.expected != null ? ` (${confirm.delta > 0 ? "+" : ""}${qty(confirm.delta)} ${showUnit(confirm.unit)}${manage && confirm.value_cents ? `, ${money(confirm.value_cents)}` : ""})` : ""}. Anything sold or delivered since it was counted still counts.
          </p>
        </Dialog>
      )}
    </Dialog>
  );
}
