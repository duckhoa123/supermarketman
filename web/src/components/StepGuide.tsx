import { useRef, useState } from "react";
import { API_URL, api, uploadFile } from "../lib/api";
import type { RecipeMedia } from "../lib/inventory";
import { Dialog } from "./PosDialogs";

const short = (s: string, n = 48) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** One photo or video, shown whole on a soft background (portrait phone shots aren't cropped). */
function Tile({ m }: { m: RecipeMedia }) {
  const src = `${API_URL}${m.url}`;
  return (
    <figure className="sg-tile">
      <div className="sg-frame">
        {m.kind === "video"
          ? <video src={src} controls preload="metadata" playsInline />
          : <a href={src} target="_blank" rel="noreferrer"><img src={src} alt={m.caption ?? ""} loading="lazy" /></a>}
      </div>
      {m.caption && <figcaption>{m.caption}</figcaption>}
    </figure>
  );
}

/** "Photo & video step guide": the recipe's media grouped into the general guide and each step of the method.
 * With `edit`, an Add / manage media button opens the place to upload, move between steps, caption and remove. */
export default function StepGuide({ base, itemId, media, steps, edit, onChange }: {
  base: string; itemId: string; media: RecipeMedia[]; steps: string[]; edit?: boolean; onChange?: (m: RecipeMedia[]) => void;
}) {
  const [managing, setManaging] = useState(false);
  const groups: { label: string; items: RecipeMedia[] }[] = [
    { label: "General guide", items: media.filter((m) => m.step == null) },
    ...Array.from(new Set(media.map((m) => m.step).filter((s): s is number => s != null))).sort((a, b) => a - b)
      .map((n) => ({ label: `Step ${n}${steps[n - 1] ? ` · ${short(steps[n - 1])}` : ""}`, items: media.filter((m) => m.step === n) })),
  ].filter((g) => g.items.length);
  if (!edit && !media.length) return null;
  return (
    <section className="sg">
      <div className="sg-head">
        <h3 className="sg-title">Photo &amp; video step guide</h3>
        {edit && <button type="button" className="btn sg-manage" onClick={() => setManaging(true)}><span aria-hidden>＋</span> Add / manage media</button>}
      </div>
      {groups.length === 0 && <p className="muted small" style={{ margin: 0 }}>No photos or videos yet. Show the plating, the texture to aim for, or a tricky step.</p>}
      {groups.map((g) => (
        <div key={g.label} className="sg-group">
          <h4>{g.label}</h4>
          <div className="sg-grid">{g.items.map((m) => <Tile key={m.id} m={m} />)}</div>
        </div>
      ))}
      {managing && onChange && (
        <ManageMedia base={base} itemId={itemId} media={media} steps={steps} onChange={onChange} onClose={() => setManaging(false)} />
      )}
    </section>
  );
}

function ManageMedia({ base, itemId, media, steps, onChange, onClose }: {
  base: string; itemId: string; media: RecipeMedia[]; steps: string[]; onChange: (m: RecipeMedia[]) => void; onClose: () => void;
}) {
  const [forStep, setForStep] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const stepCount = Math.max(steps.length, ...media.map((m) => m.step ?? 0));
  const stepOptions = (
    <>
      <option value="">General guide</option>
      {Array.from({ length: stepCount }, (_, i) => (
        <option key={i + 1} value={i + 1}>Step {i + 1}{steps[i] ? ` · ${short(steps[i], 40)}` : ""}</option>
      ))}
    </>
  );

  async function upload(files: FileList | null) {
    if (!files?.length) return;
    setError("");
    let list = media;
    for (const [n, f] of Array.from(files).entries()) {
      setBusy(files.length > 1 ? `Uploading ${n + 1} of ${files.length}…` : "Uploading…");
      try {
        const m = await uploadFile<RecipeMedia>(`${base}/recipes/${itemId}/media`, f, f.name, forStep ? { step: forStep } : {});
        list = [...list, m];
        onChange(list);
      } catch (e) {
        setError(`${f.name}: ${e instanceof Error ? e.message : "couldn't upload"}`);
      }
    }
    setBusy("");
    if (input.current) input.current.value = "";
  }

  async function edit(m: RecipeMedia, patch: { step?: number | null; caption?: string }) {
    try {
      const out = await api<RecipeMedia>(`${base}/recipe-media/${m.id}`, { method: "PUT", body: patch });
      onChange(media.map((x) => (x.id === m.id ? out : x)));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save.");
    }
  }

  async function remove(m: RecipeMedia) {
    try {
      await api(`${base}/recipe-media/${m.id}`, { method: "DELETE" });
      onChange(media.filter((x) => x.id !== m.id));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't remove it.");
    }
  }

  return (
    <Dialog title="Photo & video step guide" onClose={onClose} width="min(720px, 100%)"
      footer={<button className="btn primary" style={{ marginLeft: "auto" }} onClick={onClose}>Done</button>}>
      <div className="sg-upload">
        <label className="ed-field" style={{ flex: 1 }}><span>Add to</span>
          <select className="select" value={forStep} onChange={(e) => setForStep(e.target.value)}>{stepOptions}</select></label>
        <input ref={input} type="file" accept="image/jpeg,image/png,image/webp,image/gif,video/mp4,video/webm,video/quicktime" multiple hidden
          onChange={(e) => void upload(e.target.files)} />
        <button className="btn primary" disabled={!!busy} onClick={() => input.current?.click()}>{busy || "Upload photos or videos"}</button>
      </div>
      <p className="small muted" style={{ margin: 0 }}>Photos up to 10 MB, videos up to 60 MB. Steps come from the method, one per line.</p>
      {error && <p className="small error" role="alert">{error}</p>}
      {media.length === 0 ? <p className="muted">Nothing added yet.</p> : (
        <ul className="sg-list">
          {media.map((m) => (
            <li key={m.id}>
              <div className="sg-thumb">
                {m.kind === "video" ? <video src={`${API_URL}${m.url}`} preload="metadata" muted /> : <img src={`${API_URL}${m.url}`} alt="" />}
              </div>
              <div className="sg-fields">
                <select className="select" aria-label="Show it in" value={m.step ?? ""}
                  onChange={(e) => void edit(m, { step: e.target.value ? Number(e.target.value) : null })}>{stepOptions}</select>
                <input className="input" placeholder="Caption (optional)" defaultValue={m.caption ?? ""} maxLength={300}
                  onBlur={(e) => e.target.value.trim() !== (m.caption ?? "") && void edit(m, { caption: e.target.value })} />
              </div>
              <button className="ed-x" aria-label="Remove" onClick={() => void remove(m)}>×</button>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}
