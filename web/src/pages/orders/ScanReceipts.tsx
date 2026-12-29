import { useEffect, useRef, useState } from "react";
import { useApi } from "../../hooks";
import { uploadFile, type OrderScan } from "../../lib/api";
import { prepareUpload } from "../../lib/image";
import { timeAgo } from "../../lib/format";

/** Scan customer receipts into orders, for when the POS can't send them (e.g. Clover is disconnected). */
export default function ScanReceipts({ locationId, onOpen }: { locationId: string; onOpen: (id: string) => void }) {
  const { data, reload, error } = useApi<OrderScan[]>(`/locations/${locationId}/order-scans`);
  const camera = useRef<HTMLInputElement>(null);
  const files = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  // While a scan is being read, look again every few seconds.
  const reading = data?.some((s) => s.status === "processing");
  useEffect(() => {
    if (!reading) return;
    const t = window.setTimeout(() => void reload(), 4000);
    return () => window.clearTimeout(t);
  }, [reading, data, reload]);

  async function upload(list: FileList | null) {
    if (!list?.length) return;
    setBusy(true);
    setMessage("");
    try {
      let last: OrderScan | null = null;
      for (const file of Array.from(list)) {
        const { blob, name } = await prepareUpload(file);
        last = await uploadFile<OrderScan>(`/locations/${locationId}/order-scans`, blob, name);
      }
      await reload();
      if (list.length === 1 && last) onOpen(last.id);
      else setMessage(`${list.length} photos uploaded. Open each one to check its receipts.`);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : "Upload failed.");
    } finally {
      setBusy(false);
      if (camera.current) camera.current.value = "";
      if (files.current) files.current.value = "";
    }
  }

  const waiting = data?.filter((s) => s.status === "review" || s.status === "processing" || s.status === "failed") ?? [];
  const done = data?.filter((s) => s.status === "confirmed") ?? [];
  const label = (s: OrderScan) => {
    if (s.status === "processing") return "Reading…";
    const n = s.orders.length;
    return `${n} receipt${n === 1 ? "" : "s"}${s.orders[0]?.day ? ` · ${s.orders[0].day}` : ""}`;
  };
  return (
    <div className="stack" style={{ gap: 16 }}>
      <section className="panel scan-box">
        <div>
          <h2>Scan customer receipts</h2>
          <p className="small muted">
            Lay the receipts flat in good light; one photo can hold several. Each becomes an order, with its items, tax
            and tip, once you've checked it.
          </p>
        </div>
        <div className="row">
          <button className="btn primary" disabled={busy} onClick={() => camera.current?.click()}>{busy ? "Uploading…" : "Take a photo"}</button>
          <button className="btn" disabled={busy} onClick={() => files.current?.click()}>Upload photos or PDF</button>
        </div>
        <input ref={camera} type="file" accept="image/*" capture="environment" hidden onChange={(e) => void upload(e.target.files)} />
        <input ref={files} type="file" accept="image/*,application/pdf" multiple hidden onChange={(e) => void upload(e.target.files)} />
        {message && <p className="small" role="status">{message}</p>}
      </section>
      {error && <p className="error">{error}</p>}
      {waiting.length > 0 && (
        <section className="panel">
          <h2>To check</h2>
          <ul className="list">
            {waiting.map((s) => (
              <li key={s.id} className="spread">
                <div>
                  <strong>{label(s)}</strong>
                  <div className="small muted">{s.file_name ?? "Photo"} · uploaded {s.created_at && timeAgo(s.created_at)}</div>
                </div>
                <div className="row">
                  <span className={`pill ${s.status === "failed" ? "low" : "warn"}`}>
                    {s.status === "processing" ? "reading…" : s.status === "review" ? "needs checking" : "couldn't read"}
                  </span>
                  <button className="btn small primary" onClick={() => onOpen(s.id)}>Open</button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className="panel">
        <h2>Saved</h2>
        {done.length === 0 && <p className="muted">No receipts saved yet.</p>}
        <ul className="list">
          {done.map((s) => (
            <li key={s.id} className="spread">
              <div>
                <strong>{s.order_count} order{s.order_count === 1 ? "" : "s"} · {s.total}</strong>
                <div className="small muted">{label(s)} · saved {s.confirmed_at && timeAgo(s.confirmed_at)}</div>
              </div>
              <button className="btn small" onClick={() => onOpen(s.id)}>View</button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
