import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useApp } from "../context";
import { useApi } from "../hooks";
import { NewOrderDialog } from "../components/PosDialogs";
import ReceiptReview from "../components/ReceiptReview";
import { PERIODS } from "../lib/format";
import ScanReceipts from "./orders/ScanReceipts";

type OrderRow = {
  id: string;
  opened: string;
  status: string;
  total: string;
  table: string | null;
  employee: string | null;
  items: string;
};

export default function Orders() {
  const { location } = useApp();
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "scan" ? "scan" : "list";
  const openScan = params.get("scan");
  const [scanVersion, setScanVersion] = useState(0);
  const [period, setPeriod] = useState("today");
  const [status, setStatus] = useState("");
  const pos = useApi<{ pos: string | null }>(`/locations/${location.id}/pos-write`);
  const [ordering, setOrdering] = useState(false);
  const [notice, setNotice] = useState("");
  const { data, error, reload } = useApi<{ total_matching: number; orders: OrderRow[] }>(
    `/locations/${location.id}/orders?period=${period}&limit=50${status ? `&status=${status}` : ""}`
  );

  const tabs = (
    <div className="seg supplies-tabs" role="tablist" aria-label="Orders">
      <button role="tab" aria-selected={tab === "list"} className={tab === "list" ? "on" : ""} onClick={() => setParams({})}>Orders</button>
      <button role="tab" aria-selected={tab === "scan"} className={tab === "scan" ? "on" : ""} onClick={() => setParams({ tab: "scan" })}>Scan receipts</button>
    </div>
  );

  if (tab === "scan") {
    return (
      <>
        <div className="page-head">
          <div>
            <h1>Orders</h1>
            <p>Scan customer receipts to record orders your POS can't send right now.</p>
          </div>
        </div>
        {tabs}
        <ScanReceipts key={scanVersion} locationId={location.id} onOpen={(id) => setParams({ tab: "scan", scan: id })} />
        {openScan && (
          <ReceiptReview key={openScan} scanId={openScan}
            onClose={() => { setParams({ tab: "scan" }); setScanVersion((v) => v + 1); void reload(); }} />
        )}
      </>
    );
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Orders</h1>
          <p>{data ? `${data.total_matching} orders` : "Orders from your POS"}</p>
        </div>
        <div className="row">
          <select className="select" value={period} onChange={(e) => setPeriod(e.target.value)} aria-label="Period">
            {PERIODS.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </select>
          <select className="select" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
            <option value="">All statuses</option>
            <option value="open">Open</option>
            <option value="paid">Paid</option>
            <option value="refunded">Refunded</option>
            <option value="void">Void</option>
          </select>
          <button className="btn primary" onClick={() => (pos.data?.pos ? setOrdering(true)
            : setNotice("Connect Clover in Settings first: orders you make here are sent to Clover."))}>
            + New order
          </button>
        </div>
      </div>
      {tabs}
      {pos.data && !pos.data.pos && (
        <div className="notice pos-off" role="status">
          <span>Clover isn't connected, so new orders don't come in on their own. Scan the customer receipts to add them.</span>
          <button className="btn small primary" onClick={() => setParams({ tab: "scan" })}>Scan receipts</button>
        </div>
      )}
      {notice && <p className="notice">{notice}</p>}
      {error && <p className="error">{error}</p>}
      {ordering && pos.data?.pos && (
        <NewOrderDialog locationId={location.id} pos={pos.data.pos} onClose={() => setOrdering(false)}
          onDone={(m) => { setOrdering(false); setNotice(m); if (period !== "today") setPeriod("today"); else void reload(); }} />
      )}
      {data && (
        <div className="panel table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th>Opened</th>
                <th>Table</th>
                <th>Staff</th>
                <th>Items</th>
                <th>Status</th>
                <th className="num">Total</th>
              </tr>
            </thead>
            <tbody>
              {data.orders.map((o) => (
                <tr key={o.id}>
                  <td>{o.opened}</td>
                  <td>{o.table ?? "–"}</td>
                  <td>{o.employee ?? "–"}</td>
                  <td className="small">{o.items}</td>
                  <td>
                    <span className={`pill ${o.status === "open" ? "warn" : o.status === "paid" ? "good" : ""}`}>
                      {o.status}
                    </span>
                  </td>
                  <td className="num">{o.total}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {data.orders.length === 0 && <p className="empty">No orders in this period.</p>}
        </div>
      )}
    </>
  );
}
