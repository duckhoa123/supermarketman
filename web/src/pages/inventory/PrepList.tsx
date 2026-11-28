import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Dialog } from "../../components/PosDialogs";
import { useApp } from "../../context";
import { useApi } from "../../hooks";
import { api } from "../../lib/api";
import { draftKey, loadDraft, qty, saveDraft } from "../../lib/inventory";

type PlanItem = { item_id: string; name: string; unit: string | null; batch_qty: number | null; category: string | null;
  has_recipe: boolean; forecast: number };
type Plan = { day: string; basis: string; items: PlanItem[] };
type Line = { item_id: string; name: string; unit: string | null; batch_qty: number | null; on_hand: number | null;
  forecast: number | null; suggested: number | null; qty: number; done: boolean; done_by_name?: string; done_at: string | null };
type PrepListT = { id: string; for_day: string; status: "open" | "done"; note: string | null; created_by: string | null;
  created_by_name?: string; assigned_to: string | null; assigned_to_name?: string; created_at: string;
  completed_at: string | null; completed_by_name?: string; done: number; total: number; lines: Line[] };
type Person = { id: string; name: string; email: string; role: string };
/** Making a list on this device: the day, what's on hand, and what to prep (kept if the page is closed). */
type Draft = { step: "count" | "suggest"; day: string; onHand: Record<string, string>; make: Record<string, string>;
  skip: Record<string, boolean> };

const showUnit = (u: string | null | undefined) => (u === "l" ? "L" : u || "each");
const WHOLE = new Set(["each", "portion", "portions", "dozen", "case", "box", "bag", "tray", "pan"]);
/** The same rounding as the server: whole pieces or portions, else tenths. */
const roundUp = (n: number, unit: string | null) => (n <= 1e-9 ? 0 : WHOLE.has((unit || "each").toLowerCase()) ? Math.ceil(n - 1e-9) : Math.ceil(n * 10 - 1e-9) / 10);
const dayLabel = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
const localISO = (d: Date) => d.toLocaleDateString("en-CA");
const batches = (n: number, b: number | null) => (b ? `${qty(Math.round((n / b) * 10) / 10)} batch${Math.abs(n / b - 1) < 0.05 ? "" : "es"}` : "");

/** Prep list: count the prep on hand, see what to make for a day (from sales), send the list to someone, and tick
 * items off as they're made. The sender is told when it's all done. */
export default function PrepListPanel() {
  const { location } = useApp();
  const base = `/locations/${location.id}`;
  const [params, setParams] = useSearchParams();
  const key = draftKey(location.id, "prep");
  const [draft, setDraftState] = useState<Draft | null>(() => loadDraft<Draft>(key));
  const setDraft = (d: Draft | null) => { setDraftState(d); saveDraft(key, d); };
  const lists = useApi<{ lists: PrepListT[]; me: string }>(`${base}/prep-lists`);
  const [notice, setNotice] = useState("");
  const open = params.get("list");
  // Keep the rest of the address (Menu → Prep items → Prep list) and only change which list is open.
  const go = (list: string | null) => setParams((prev) => {
    const n = new URLSearchParams(prev);
    if (list) n.set("list", list); else n.delete("list");
    return n;
  });

  if (open) return <Checklist base={base} id={open} onBack={() => { go(null); void lists.reload(); }} />;
  if (draft) {
    return <MakeList base={base} draft={draft} onChange={setDraft} onCancel={() => setDraft(null)}
      onCreated={(p) => { setDraft(null); setNotice(p.assigned_to_name ? `Prep list sent to ${p.assigned_to_name}.` : "Prep list created."); void lists.reload(); }} />;
  }

  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const me = lists.data?.me;
  const all = lists.data?.lists ?? [];
  const toMe = all.filter((p) => p.assigned_to === me);
  const byMe = all.filter((p) => p.created_by === me && p.assigned_to !== me);
  const others = all.filter((p) => p.assigned_to !== me && p.created_by !== me);
  const group = (title: string, rows: PrepListT[], empty?: string) => (rows.length || empty) ? (
    <div className="panel">
      <h2>{title}</h2>
      {rows.length === 0 ? <p className="small muted" style={{ margin: 0 }}>{empty}</p> : (
        <ul className="pl-lists">
          {rows.map((p) => (
            <li key={p.id}>
              <button className="pl-list-row" onClick={() => go(p.id)}>
                <span className="pl-list-main">
                  <strong>Prep for {dayLabel(p.for_day)}</strong>
                  <span className="small muted">
                    {p.created_by_name ?? "Someone"}{p.assigned_to_name ? ` → ${p.assigned_to_name}` : ""} · {p.total} item{p.total === 1 ? "" : "s"}
                  </span>
                </span>
                <span className="pl-progress" aria-label={`${p.done} of ${p.total} done`}><span style={{ width: `${(p.done / Math.max(1, p.total)) * 100}%` }} /></span>
                {p.status === "done" ? <span className="pill good">Done</span> : <span className="small muted nowrap">{p.done} / {p.total}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  ) : null;

  return (
    <div className="stack">
      {notice && <p className="notice small" role="status">{notice}</p>}
      <div className="panel spread">
        <div>
          <h2 style={{ margin: 0 }}>Make a prep list</h2>
          <p className="small muted" style={{ margin: "4px 0 0" }}>Count the prep you have, and Pass suggests what to make for tomorrow from your sales. Then send it to someone to tick off.</p>
        </div>
        <button className="btn primary" onClick={() => setDraft({ step: "count", day: localISO(tomorrow), onHand: {}, make: {}, skip: {} })}>Start prep list</button>
      </div>
      {lists.error && <p className="error">{lists.error}</p>}
      {group("Sent to you", toMe, "Nothing sent to you yet.")}
      {group("Sent by you", byMe)}
      {group("Other lists", others)}
    </div>
  );
}

function MakeList({ base, draft, onChange, onCancel, onCreated }: {
  base: string; draft: Draft; onChange: (d: Draft) => void; onCancel: () => void; onCreated: (p: PrepListT) => void;
}) {
  const plan = useApi<Plan>(`${base}/prep-lists/plan?day=${draft.day}`);
  const [search, setSearch] = useState("");
  const [sending, setSending] = useState(false);
  const items = plan.data?.items ?? [];
  const q = search.trim().toLowerCase();
  const shown = items.filter((i) => !q || i.name.toLowerCase().includes(q));
  const onHand = (i: PlanItem) => Number(draft.onHand[i.item_id] || 0) || 0;
  const suggested = (i: PlanItem) => roundUp(Math.max(0, i.forecast - onHand(i)), i.unit);
  const make = (i: PlanItem) => draft.make[i.item_id] ?? (suggested(i) ? String(suggested(i)) : "");
  const included = (i: PlanItem) => !draft.skip[i.item_id] && Number(make(i)) > 0;
  const chosen = items.filter(included);
  const counted = items.filter((i) => (draft.onHand[i.item_id] ?? "").trim() !== "").length;

  function next() {
    // Fresh suggestions from the counts: what was typed on the next step before is worked out again.
    onChange({ ...draft, step: "suggest", make: {}, skip: {} });
    setSearch("");
  }

  const header = (
    <div className="spread">
      <div>
        <h2 style={{ margin: 0 }}>{draft.step === "count" ? "What prep do you have?" : `What to prep for ${dayLabel(draft.day)}`}</h2>
        <p className="small muted" style={{ margin: "4px 0 0" }}>
          {draft.step === "count" ? "Step 1 of 2: count each prep item on hand. Blank means none." : `Step 2 of 2. ${plan.data?.basis ?? ""}${plan.data?.basis?.startsWith("Based") ? ", less what's on hand." : ""}`}
        </p>
      </div>
      <button className="btn small danger" onClick={() => { if (window.confirm("Throw this prep list away?")) onCancel(); }}>Cancel</button>
    </div>
  );

  if (plan.error) return <div className="stack">{header}<p className="error">{plan.error}</p></div>;
  return (
    <div className="stack inv-sheet">
      {header}
      <div className="row" style={{ gap: 10, flexWrap: "wrap" }}>
        <input className="input fb-search" style={{ maxWidth: 360 }} placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} />
        {draft.step === "count" && (
          <label className="row small" style={{ gap: 8 }}>Prep for
            <input className="input" type="date" style={{ width: "auto" }} value={draft.day} min={localISO(new Date())}
              onChange={(e) => e.target.value && onChange({ ...draft, day: e.target.value })} /></label>
        )}
      </div>
      {!plan.data ? <p className="muted">Loading…</p> : items.length === 0 ? (
        <p className="empty">No prep items yet. Add your broths, sauces and doughs under Menu → Prep items.</p>
      ) : draft.step === "count" ? (
        <ol className="inv-sheet-list">
          {shown.map((i) => {
            const v = draft.onHand[i.item_id] ?? "";
            return (
              <li key={i.item_id}>
                <div className="inv-sheet-name"><strong>{i.name}</strong>{i.batch_qty ? <span className="small muted">One batch makes {qty(i.batch_qty)} {showUnit(i.unit)}</span> : null}</div>
                <label className="inv-sheet-qty">
                  <input className={`input ${v.trim() ? "done" : ""}`} inputMode="decimal" placeholder="Qty" aria-label={`${i.name} on hand, ${showUnit(i.unit)}`} value={v}
                    onChange={(e) => onChange({ ...draft, onHand: { ...draft.onHand, [i.item_id]: e.target.value.replace(",", ".") } })} />
                  <span className="small muted">{showUnit(i.unit)}</span>
                </label>
              </li>
            );
          })}
          {shown.length === 0 && <li className="small muted">No prep items match “{search}”.</li>}
        </ol>
      ) : (
        <div className="panel table-wrap" style={{ padding: 0 }}>
          <table className="data pl-suggest">
            <thead><tr><th style={{ width: 36 }} /><th>Prep item</th><th className="num">On hand</th>
              <th className="num"><span className="tip tip-left" tabIndex={0} data-tip="What the day is expected to use, from sales of the dishes it goes in">Needed</span></th>
              <th className="num">To prep</th></tr></thead>
            <tbody>
              {shown.map((i) => {
                const v = make(i);
                return (
                  <tr key={i.item_id} className={included(i) ? "" : "pl-off"}>
                    <td><input type="checkbox" aria-label={`Include ${i.name}`} checked={included(i)}
                      onChange={(e) => onChange({ ...draft, skip: { ...draft.skip, [i.item_id]: !e.target.checked },
                        make: e.target.checked && !(Number(v) > 0) ? { ...draft.make, [i.item_id]: String(i.batch_qty ?? 1) } : draft.make })} /></td>
                    <td><strong>{i.name}</strong>{!i.has_recipe && <div className="small muted">No recipe yet</div>}</td>
                    <td className="num">{qty(onHand(i))} <span className="muted small">{showUnit(i.unit)}</span></td>
                    <td className="num">{i.forecast ? <>{qty(roundUp(i.forecast, i.unit))} <span className="muted small">{showUnit(i.unit)}</span></> : <span className="muted">–</span>}</td>
                    <td className="num">
                      <span className="pl-make">
                        <input className="input" inputMode="decimal" aria-label={`${i.name} to prep, ${showUnit(i.unit)}`} value={v} placeholder="0"
                          onChange={(e) => onChange({ ...draft, make: { ...draft.make, [i.item_id]: e.target.value.replace(",", ".") }, skip: { ...draft.skip, [i.item_id]: false } })} />
                        <span className="small muted">{showUnit(i.unit)}</span>
                      </span>
                      {Number(v) > 0 && i.batch_qty ? <div className="small muted">≈ {batches(Number(v), i.batch_qty)}</div> : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {/* The main button sits on the left: the assistant is in the bottom-right corner. */}
      <div className="inv-sheet-foot" style={{ justifyContent: "flex-start" }}>
        {draft.step === "count" ? (
          <>
            <button className="btn primary" disabled={!items.length} onClick={next}>Next</button>
            <span className="small"><strong>{counted}</strong> of {items.length} counted</span>
          </>
        ) : (
          <>
            <button className="btn primary" disabled={!chosen.length} onClick={() => setSending(true)}>Create prep list</button>
            <button className="btn" onClick={() => onChange({ ...draft, step: "count" })}>Back</button>
            <span className="small"><strong>{chosen.length}</strong> item{chosen.length === 1 ? "" : "s"} to prep</span>
          </>
        )}
      </div>
      {sending && (
        <SendDialog base={base} day={draft.day} count={chosen.length} onClose={() => setSending(false)}
          lines={chosen.map((i) => ({ item_id: i.item_id, qty: Number(make(i)), on_hand: onHand(i), forecast: i.forecast }))}
          onCreated={onCreated} />
      )}
    </div>
  );
}

function SendDialog({ base, day, count, lines, onClose, onCreated }: {
  base: string; day: string; count: number; lines: { item_id: string; qty: number; on_hand: number; forecast: number }[];
  onClose: () => void; onCreated: (p: PrepListT) => void;
}) {
  const team = useApi<{ team: Person[] }>(`${base}/team`);
  const [to, setTo] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function create() {
    if (!to) return setError("Choose who'll do the prep.");
    setBusy(true);
    try {
      onCreated(await api<PrepListT>(`${base}/prep-lists`, { method: "POST", body: { for_day: day, assigned_to: to, note, lines } }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't create the list.");
      setBusy(false);
    }
  }
  return (
    <Dialog title="Create prep list" onClose={onClose} narrow
      footer={<div className="row" style={{ width: "100%" }}>
        <span style={{ flex: 1 }} />
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy} onClick={() => void create()}>{busy ? "Sending…" : "Create and send"}</button>
      </div>}>
      <p className="small muted" style={{ margin: 0 }}>{count} item{count === 1 ? "" : "s"} to prep for {dayLabel(day)}. They'll get a notification, and you'll get one when it's all done.</p>
      <label className="ed-field"><span>Assign to</span>
        <select className="select" value={to} onChange={(e) => setTo(e.target.value)}>
          <option value="">Choose someone…</option>
          {(team.data?.team ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}{p.role !== "staff" ? ` (${p.role})` : ""}</option>)}
        </select></label>
      <label className="ed-field"><span>Note (optional)</span>
        <textarea className="input" rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Start the stock first" /></label>
      {error && <p className="small error" role="alert">{error}</p>}
    </Dialog>
  );
}

function Checklist({ base, id, onBack }: { base: string; id: string; onBack: () => void }) {
  const { me, location } = useApp();
  const got = useApi<PrepListT>(`${base}/prep-lists/${id}`);
  const [list, setList] = useState<PrepListT | null>(null);
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");
  useEffect(() => { if (got.data) setList(got.data); }, [got.data]);
  const p = list;
  const q = search.trim().toLowerCase();
  const shown = useMemo(() => (p?.lines ?? []).filter((l) => !q || l.name.toLowerCase().includes(q)), [p, q]);

  async function tick(l: Line, done: boolean) {
    if (!p) return;
    setError("");
    setList({ ...p, lines: p.lines.map((x) => (x.item_id === l.item_id ? { ...x, done } : x)), done: p.done + (done ? 1 : -1) });
    try {
      setList(await api<PrepListT>(`${base}/prep-lists/${p.id}/tick`, { method: "POST", body: { item_id: l.item_id, done } }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save that tick.");
      void got.reload();
    }
  }

  async function remove() {
    if (!p || !window.confirm("Delete this prep list?")) return;
    try {
      await api(`${base}/prep-lists/${p.id}`, { method: "DELETE" });
      onBack();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't delete it.");
    }
  }

  if (got.error) return <div className="stack"><button className="btn small" style={{ alignSelf: "flex-start" }} onClick={onBack}>← Prep lists</button><p className="error">{got.error}</p></div>;
  if (!p) return <p className="muted">Loading…</p>;
  const canDelete = p.created_by === me?.id || location.role !== "staff";
  return (
    <div className="stack inv-sheet">
      <div className="spread">
        <div>
          <button className="linkish small" onClick={onBack}>← Prep lists</button>
          <h2 style={{ margin: "6px 0 0" }}>Prep for {dayLabel(p.for_day)}</h2>
          <p className="small muted" style={{ margin: "4px 0 0" }}>
            From {p.created_by_name ?? "someone"}{p.assigned_to_name ? ` to ${p.assigned_to_name}` : ""}{p.note ? ` · “${p.note}”` : ""}
          </p>
        </div>
        {canDelete && <button className="btn small danger" onClick={() => void remove()}>Delete</button>}
      </div>
      {p.status === "done" && (
        <p className="notice small" role="status">All done{p.completed_by_name ? ` by ${p.completed_by_name}` : ""}.{p.created_by !== me?.id && p.created_by_name ? ` ${p.created_by_name} has been told.` : ""}</p>
      )}
      <div className="pl-progress pl-progress-lg" aria-label={`${p.done} of ${p.total} done`}><span style={{ width: `${(p.done / Math.max(1, p.total)) * 100}%` }} /></div>
      <input className="input fb-search" style={{ maxWidth: 360 }} placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} />
      {error && <p className="small error" role="alert">{error}</p>}
      <ul className="pl-check">
        {shown.map((l) => (
          <li key={l.item_id} className={l.done ? "is-done" : ""}>
            <label>
              <input type="checkbox" checked={l.done} onChange={(e) => void tick(l, e.target.checked)} />
              <span className="pl-check-name"><strong>{l.name}</strong>
                {l.done && l.done_by_name ? <span className="small muted">Done by {l.done_by_name}</span> : l.on_hand != null ? <span className="small muted">{qty(l.on_hand)} {showUnit(l.unit)} on hand</span> : null}</span>
              <span className="pl-check-qty"><strong>{qty(l.qty)} {showUnit(l.unit)}</strong>{l.batch_qty ? <span className="small muted">≈ {batches(l.qty, l.batch_qty)}</span> : null}</span>
            </label>
          </li>
        ))}
        {shown.length === 0 && <li className="small muted" style={{ padding: 14 }}>Nothing matches “{search}”.</li>}
      </ul>
      <p className="small muted" style={{ margin: 0 }}><strong>{p.done}</strong> of {p.total} done</p>
    </div>
  );
}
