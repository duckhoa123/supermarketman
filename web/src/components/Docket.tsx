import { lazy, Suspense, useState } from "react";
import { createPortal } from "react-dom";
import { api, type Proposal } from "../lib/api";

// The full check screens, opened over the chat for a photographed invoice or receipt.
const InvoiceReview = lazy(() => import("./InvoiceReview"));
const ReceiptReview = lazy(() => import("./ReceiptReview"));

const HEADINGS: Record<Proposal["kind"], string> = {
  review_reply: "Reply to review",
  low_stock_threshold: "Low-stock alert",
  alert_rule: "Alert setting",
  purchase_order: "Supplier order",
  customer_order: "Your order",
  booking: "Table booking",
  nutrition_goals: "Daily goals",
  menu_items: "Menu",
  menu_item_change: "Menu change",
  inventory_item: "Inventory",
  waste: "Waste",
  table_booking: "Table booking",
  prep_list: "Prep list",
  invoice_scan: "Supplier invoice",
  receipt_scan: "Customer receipt",
};

const BUTTONS: Partial<Record<Proposal["kind"], string>> = {
  review_reply: "Post reply",
  purchase_order: "Approve and send",
  customer_order: "Place order",
  booking: "Request table",
  nutrition_goals: "Save goals",
  menu_items: "Add to menu",
  menu_item_change: "Save change",
  inventory_item: "Add to inventory",
  waste: "Log waste",
  table_booking: "Book table",
  prep_list: "Create prep list",
  invoice_scan: "Add to stock",
  receipt_scan: "Save order",
};

/** Something an agent prepared, waiting for a person's OK. Styled as a kitchen docket.
 * Nothing is posted, sent, ordered or booked until the button is pressed. */
export default function Docket({ proposal, locationId, onDone }: {
  proposal: Proposal;
  locationId?: string;
  /** Called after the action went through, e.g. to refresh the agent's Working on list. */
  onDone?: () => void;
}) {
  const [state, setState] = useState<"waiting" | "saving" | "done" | "dismissed">("waiting");
  const [text, setText] = useState(proposal.reply_text ?? "");
  const [error, setError] = useState("");
  const [result, setResult] = useState("");
  const [added, setAdded] = useState(0); // menu items already added, so trying again carries on from there
  const [checking, setChecking] = useState(false);
  const isScan = proposal.kind === "invoice_scan" || proposal.kind === "receipt_scan";
  const scanPath = `/locations/${locationId}/${proposal.kind === "invoice_scan" ? "invoices" : "order-scans"}/${proposal.scan_id}`;

  /** After the check screen closes: was it saved or thrown away there? */
  async function closeCheck() {
    setChecking(false);
    try {
      const s = await api<{ status: string }>(scanPath);
      if (s.status === "confirmed") {
        setResult(proposal.kind === "invoice_scan" ? "Added to stock." : "Saved to your orders.");
        setState("done");
        onDone?.();
      } else if (s.status === "discarded") setState("dismissed");
    } catch {
      /* the card stays as it was */
    }
  }

  async function approve() {
    setState("saving");
    setError("");
    try {
      switch (proposal.kind) {
        case "review_reply":
          await api(`/locations/${locationId}/reviews/${proposal.review_id}/reply`, { method: "POST", body: { text } });
          break;
        case "low_stock_threshold":
          await api(`/locations/${locationId}/items/${proposal.item_id}`, {
            method: "PATCH",
            body: { low_stock_threshold: proposal.threshold },
          });
          break;
        case "alert_rule":
          await api(`/locations/${locationId}/alert-rules`, {
            method: "PUT",
            body: {
              kind: proposal.rule_kind,
              channels: proposal.channels ?? ["push"],
              params: proposal.params ?? {},
              enabled: proposal.enabled ?? true,
            },
          });
          break;
        case "purchase_order":
          await api(`/locations/${locationId}/purchase-orders/${proposal.purchase_order_id}/approve`, {
            method: "POST",
            body: {},
          });
          setResult("Approved. It's emailed to the supplier now; see Supplies → Orders for its status.");
          break;
        case "customer_order": {
          const r = await api<{ payment: { status: string; message?: string } }>("/customer/orders", {
            method: "POST",
            body: {
              restaurant_id: proposal.restaurant_id,
              items: proposal.items,
              fulfilment: proposal.fulfilment,
              notes: proposal.notes ?? undefined,
            },
          });
          setResult(
            r.payment.status === "test"
              ? "Order placed (test mode: no card charged). Follow it under Orders."
              : "Order placed. Follow it under Orders."
          );
          break;
        }
        case "booking":
          await api("/customer/bookings", {
            method: "POST",
            body: {
              restaurant_id: proposal.restaurant_id,
              party_size: proposal.party_size,
              starts_at: proposal.starts_at,
              notes: proposal.notes ?? undefined,
            },
          });
          setResult("Requested. You'll get a notification when the restaurant confirms.");
          break;
        case "nutrition_goals":
          await api("/customer/profile", {
            method: "PUT",
            body: {
              calories_goal: proposal.goals?.calories,
              protein_goal_g: proposal.goals?.protein_g,
              carbs_goal_g: proposal.goals?.carbs_g,
              fat_goal_g: proposal.goals?.fat_g,
            },
          });
          break;
        case "menu_items": {
          const items = proposal.menu_items ?? [];
          for (let i = added; i < items.length; i++) {
            try {
              await api(`/locations/${locationId}/items`, { method: "POST",
                body: { name: items[i].name, price_cents: items[i].price_cents, category: items[i].category } });
            } catch (e) {
              throw new Error(`${i ? `${i} of ${items.length} added. ` : ""}${items[i].name}: ${e instanceof Error ? e.message : "couldn't add it"}`);
            }
            setAdded(i + 1);
          }
          setResult("Added. Open Menu to add recipes.");
          break;
        }
        case "menu_item_change":
          await api(`/locations/${locationId}/items/${proposal.item_id}/details`, { method: "PUT", body: proposal.changes });
          break;
        case "inventory_item":
          await api(`/locations/${locationId}/inventory/items`, { method: "POST", body: proposal.stock_item });
          break;
        case "waste":
          await api(`/locations/${locationId}/waste`, { method: "POST", body: proposal.waste });
          break;
        case "table_booking":
          await api(`/locations/${locationId}/bookings`, { method: "POST", body: proposal.table_booking });
          setResult("Booked. It's under Bookings.");
          break;
        case "prep_list":
          await api(`/locations/${locationId}/prep-lists`, { method: "POST", body: proposal.prep_list });
          setResult(proposal.prep_list?.assigned_to ? "Created and sent." : "Created. It's under Menu → Prep list.");
          break;
        case "invoice_scan":
          await api(`${scanPath}/confirm`, { method: "POST", body: {} });
          setResult("Added to stock.");
          break;
        case "receipt_scan":
          await api(`${scanPath}/confirm`, { method: "POST" });
          setResult("Saved to your orders.");
          break;
      }
      setState("done");
      onDone?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "That didn't go through.");
      setState("waiting");
    }
  }

  const open = state === "waiting" || state === "saving";
  return (
    <div className={`docket ${open ? "" : "done"}`}>
      <div className="docket-head">
        <span>{HEADINGS[proposal.kind]}</span>
        <span>{state === "done" ? "Done" : state === "dismissed" ? "Dismissed" : "Needs your OK"}</span>
      </div>
      <div className="docket-body">{proposal.label}</div>
      {proposal.kind === "review_reply" &&
        (open ? (
          <textarea className="textarea" value={text} onChange={(e) => setText(e.target.value)} />
        ) : (
          <p className="quote">{text}</p>
        ))}
      {proposal.details?.map((d) => <div key={d} className="small muted">{d}</div>)}
      {proposal.kind === "menu_items" && (
        <ul className="docket-lines">
          {proposal.menu_items?.map((m) => (
            <li key={m.name}>{m.name} · {m.price}{m.category ? <span className="muted"> · {m.category}</span> : null}</li>
          ))}
        </ul>
      )}
      {(proposal.kind === "purchase_order" || proposal.kind === "prep_list" || isScan) && proposal.lines && (
        <ul className="docket-lines">
          {proposal.lines.map((l, i) => (
            <li key={i}>
              {l.qty} {l.unit ?? ""} {l.name}{l.price ? <span className="muted"> · {l.price}</span> : null}
            </li>
          ))}
          {proposal.more_lines ? <li className="muted">and {proposal.more_lines} more</li> : null}
        </ul>
      )}
      {open && proposal.warnings?.map((w) => <p key={w} className="small warn-text" style={{ margin: "4px 0 0" }}>⚠ {w}</p>)}
      {proposal.kind === "customer_order" && proposal.quote && (
        <div className="docket-lines">
          {proposal.quote.lines.map((l) => (
            <div key={l.item_id} className="spread small">
              <span>
                {l.qty}× {l.name}
              </span>
            </div>
          ))}
          <div className="spread small muted">
            <span>Tax {proposal.quote.tax}</span>
            {proposal.fulfilment === "delivery" && <span>Delivery {proposal.quote.delivery_fee}</span>}
          </div>
          <div className="spread">
            <strong>Total {proposal.quote.total}</strong>
            <span className="small muted">about {proposal.quote.eta_minutes} min</span>
          </div>
        </div>
      )}
      {open && (
        <div className="row" style={{ marginTop: 10 }}>
          {(!isScan || proposal.ready) && (
            <button className="btn primary small" onClick={() => void approve()} disabled={state === "saving"}>
              {state === "saving" ? "Saving…" : BUTTONS[proposal.kind] ?? "Approve"}
            </button>
          )}
          {isScan && (
            <button className={`btn small ${proposal.ready ? "" : "primary"}`} onClick={() => setChecking(true)} disabled={state === "saving"}>
              {proposal.ready ? "Check details" : proposal.kind === "invoice_scan" ? "Check and add to stock" : "Check and save"}
            </button>
          )}
          <button className="btn small" onClick={() => setState("dismissed")}>
            Dismiss
          </button>
        </div>
      )}
      {result && state === "done" && <p className="small up">{result}</p>}
      {error && <p className="error small">{error}</p>}
      {checking && proposal.scan_id && createPortal(
        <Suspense fallback={null}>
          {proposal.kind === "invoice_scan" ? <InvoiceReview scanId={proposal.scan_id} onClose={() => void closeCheck()} />
            : <ReceiptReview scanId={proposal.scan_id} onClose={() => void closeCheck()} />}
        </Suspense>, document.body)}
    </div>
  );
}
