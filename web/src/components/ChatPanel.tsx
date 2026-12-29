import { useEffect, useRef, useState, type ReactNode } from "react";
import Docket from "./Docket";
import Avatar from "./Avatar";
import { api, fetchBlob, streamFrom, uploadFile, type AgentProfile, type ChatEvent, type ChatPhoto, type Proposal } from "../lib/api";
import { prepareUpload } from "../lib/image";

/** A conversation newer than this is picked up again when the chat opens as a page. */
const RESUME_MS = 3 * 24 * 3600_000;

export type Notice = { id: string; title: string; body: string; ask: string };

export type ChatConfig = {
  path: string;
  profile?: AgentProfile;
  greeting: string;
  starters: string[];
  toolLabels: Record<string, string>;
  placeholder: string;
  locationId?: string;
  allowDeep?: boolean;
  shareLocation?: boolean;
  /** Where attached photos (invoices, receipts, a menu) go. Without it, photos can't be attached. */
  photosPath?: string;
  /** Things the agent noticed on its own (e.g. a supplier price rise), shown at the top of the chat. */
  notices?: Notice[];
  onDismissNotice?: (id: string) => void;
};

type PageOptions = {
  /** "dock": the corner chat window (default). "page": the agent's home, where the chat is the screen. */
  variant?: "dock" | "page";
  /** Conversations list to pick the latest one up from, so the chat reads like one ongoing thread. */
  resumeFrom?: string;
  /** Shown at the top of the thread, above the conversation (the home's cards). */
  header?: ReactNode;
  /** After a docket's action went through, or a reply finished (the agent may have drafted something). */
  onChanged?: () => void;
};

/** A photo in the thread: just sent (a preview from this device) or from an earlier visit (fetched). */
type Shown = { name: string; pdf: boolean; url?: string; path?: string };
type Attached = { file: File; url: string; pdf: boolean };
const MAX_PHOTOS = 5;

function Thumb({ photo }: { photo: Shown }) {
  const [url, setUrl] = useState(photo.url);
  useEffect(() => {
    if (photo.url || !photo.path || photo.pdf) return;
    let made: string | undefined;
    let gone = false;
    fetchBlob(photo.path)
      .then((b) => { if (!gone) setUrl((made = URL.createObjectURL(b))); })
      .catch(() => undefined); // deleted after a while: the name is shown instead
    return () => { gone = true; if (made) URL.revokeObjectURL(made); };
  }, [photo.url, photo.path, photo.pdf]);
  return photo.pdf || !url ? <span className="chat-file">{photo.pdf ? "PDF" : "Photo"} · {photo.name}</span>
    : <img className="chat-photo" src={url} alt={photo.name} />;
}

type Turn =
  | { role: "user"; text: string; photos?: Shown[] }
  | { role: "ai"; text: string; tools: string[]; proposals: Proposal[]; error?: string; pending: boolean };

/** A conversation with one of the three agents, shown inside the chat window. */
export default function ChatPanel({
  path,
  profile,
  greeting,
  starters,
  toolLabels,
  placeholder,
  locationId,
  allowDeep = false,
  shareLocation = false,
  photosPath,
  notices = [],
  onDismissNotice,
  open,
  onClose,
  prompt,
  variant = "dock",
  resumeFrom,
  header,
  onChanged,
}: ChatConfig & PageOptions & {
  open: boolean;
  onClose: () => void;
  /** A question another screen asked to send (changes `nonce` each time). */
  prompt?: { text: string; nonce: number } | null;
}) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const [deep, setDeep] = useState(false);
  const [busy, setBusy] = useState(false);
  const [position, setPosition] = useState<{ lat: number; lng: number } | null>(null);
  const [photos, setPhotos] = useState<Attached[]>([]);
  const [photoError, setPhotoError] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const conversationId = useRef<string | undefined>(undefined);
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const followNew = useRef(variant === "dock"); // the page doesn't jump past its cards when a thread is resumed

  useEffect(() => {
    if (followNew.current) endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [turns]);

  useEffect(() => {
    // A new agent or restaurant starts a new conversation (or picks up the latest one, on the home page).
    setTurns([]);
    conversationId.current = undefined;
    if (!resumeFrom) return;
    let cancelled = false;
    void (async () => {
      try {
        const list = await api<{ id: string; updated_at: string }[]>(resumeFrom);
        const latest = list[0];
        if (!latest || Date.now() - new Date(latest.updated_at).getTime() > RESUME_MS) return;
        const conv = await api<{ id: string; messages: { role: string; text: string; photos?: ChatPhoto[] }[] }>(`${resumeFrom}/${latest.id}`);
        if (cancelled) return;
        const earlier: Turn[] = conv.messages
          .filter((m) => m.text.trim() || m.photos?.length)
          .slice(-30)
          .map((m) => (m.role === "user"
            ? { role: "user", text: m.text, photos: m.photos?.map((p) => ({ name: p.name ?? "photo",
                pdf: p.content_type === "application/pdf", path: photosPath && `${photosPath}/${p.id}` })) }
            : { role: "ai", text: m.text, tools: [], proposals: [], pending: false }));
        setTurns((now) => {
          if (now.length) return now; // they started typing first: keep the new conversation
          conversationId.current = conv.id;
          return earlier;
        });
      } catch {
        /* no history: start fresh */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [path, resumeFrom]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (open && variant === "dock") window.setTimeout(() => inputRef.current?.focus(), 50);
  }, [open, variant]);

  useEffect(() => {
    if (prompt?.text) void send(prompt.text);
  }, [prompt?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps

  function updateLast(fn: (t: Extract<Turn, { role: "ai" }>) => Extract<Turn, { role: "ai" }>) {
    setTurns((prev) => {
      const copy = prev.slice();
      const last = copy[copy.length - 1];
      if (last && last.role === "ai") copy[copy.length - 1] = fn(last);
      return copy;
    });
  }

  function askForPosition() {
    navigator.geolocation?.getCurrentPosition(
      (p) => setPosition({ lat: p.coords.latitude, lng: p.coords.longitude }),
      () => setPosition(null),
      { maximumAge: 300_000, timeout: 8000 }
    );
  }

  function attach(files: Iterable<File> | null | undefined) {
    const list = Array.from(files ?? []).filter((f) => f.type.startsWith("image/") || f.type === "application/pdf");
    if (fileRef.current) fileRef.current.value = "";
    if (!list.length || !photosPath) return;
    const room = MAX_PHOTOS - photos.length;
    setPhotoError(list.length > room ? `You can send up to ${MAX_PHOTOS} photos at a time.` : "");
    setPhotos([...photos, ...list.slice(0, room).map((file) => ({ file, url: URL.createObjectURL(file), pdf: file.type === "application/pdf" }))]);
  }

  /** `sending`: the photos to go with it (a question from a button or another screen goes without them). */
  async function send(text: string, sending: Attached[] = []) {
    const message = text.trim();
    if ((!message && !sending.length) || busy) return;
    setInput("");
    if (sending.length) setPhotos([]);
    setPhotoError("");
    setBusy(true);
    followNew.current = true;
    setTurns((prev) => [
      ...prev,
      { role: "user", text: message, photos: sending.map((p) => ({ name: p.file.name, pdf: p.pdf, url: p.url })) },
      { role: "ai", text: "", tools: [], proposals: [], pending: true },
    ]);
    let uploaded = !sending.length;
    try {
      const photo_ids: string[] = [];
      for (const p of sending) {
        const { blob, name } = await prepareUpload(p.file);
        photo_ids.push((await uploadFile<ChatPhoto>(photosPath!, blob, name)).id);
      }
      uploaded = true;
      await streamFrom(
        path,
        { message, ...(photo_ids.length ? { photo_ids } : {}), conversation_id: conversationId.current, deep, ...(position ?? {}) },
        (e: ChatEvent) => {
          if (e.type === "meta") conversationId.current = e.conversation_id;
          else if (e.type === "text") updateLast((t) => ({ ...t, text: t.text + e.delta }));
          else if (e.type === "tool")
            updateLast((t) => ({ ...t, tools: [...t.tools, toolLabels[e.name] ?? e.name] }));
          else if (e.type === "action") updateLast((t) => ({ ...t, proposals: [...t.proposals, e.proposal] }));
          else if (e.type === "error") updateLast((t) => ({ ...t, error: e.message }));
          else if (e.type === "done") updateLast((t) => ({ ...t, pending: false }));
        }
      );
    } catch (err) {
      if (!uploaded) { // nothing was sent: put it back in the box to try again
        setPhotos(sending);
        setInput(message);
      }
      updateLast((t) => ({ ...t, pending: false, error: err instanceof Error ? err.message : "Something went wrong." }));
    } finally {
      updateLast((t) => ({ ...t, pending: false }));
      setBusy(false);
      onChanged?.();
    }
  }

  function newChat() {
    setTurns([]);
    conversationId.current = undefined;
  }

  return (
    <div className={`chat ${variant === "page" ? "chat-page" : ""}`}>
      {variant === "dock" && (
      <header className="chat-head">
        {profile && <Avatar profile={profile} size={36} />}
        <div className="chat-who">
          <strong>{profile?.display_name ?? "Assistant"}</strong>
          <span className="small muted">{profile?.label}</span>
        </div>
        {turns.length > 0 && (
          <button className="btn small" onClick={newChat}>
            New chat
          </button>
        )}
        <button className="icon-btn" onClick={onClose} aria-label="Close chat">
          ✕
        </button>
      </header>
      )}

      <div className="thread">
        {header}
        {variant === "page" && (
          <div className="thread-divider">
            <span>Chat with {profile?.display_name ?? "your agent"}</span>
            {turns.length > 0 && (
              <button className="linkish small" onClick={newChat}>Start a new chat</button>
            )}
          </div>
        )}
        {notices.map((n) => (
          <section key={n.id} className="notice">
            <strong>{n.title}</strong>
            <p className="small body">{n.body}</p>
            <div className="row">
              <button className="btn primary small" disabled={busy} onClick={() => { onDismissNotice?.(n.id); void send(n.ask); }}>
                Ask {profile?.display_name ?? "about this"}
              </button>
              <button className="btn small" onClick={() => onDismissNotice?.(n.id)}>Got it</button>
            </div>
          </section>
        ))}
        {turns.length === 0 && (
          <>
            <p className="msg-ai">{greeting}</p>
            <div className="starters">
              {starters.map((s) => (
                <button key={s} onClick={() => void send(s)}>
                  {s}
                </button>
              ))}
            </div>
          </>
        )}
        {turns.map((t, i) =>
          t.role === "user" ? (
            <div key={i} className="msg-user">
              {t.photos && t.photos.length > 0 && <div className="chat-photos">{t.photos.map((p, j) => <Thumb key={j} photo={p} />)}</div>}
              {t.text}
            </div>
          ) : (
            <div key={i} className="msg-ai">
              {t.tools.length > 0 && (
                <div className="tools">
                  {t.tools.map((tool, j) => (
                    <span key={j} className="tool-chip">
                      {tool}
                    </span>
                  ))}
                </div>
              )}
              {t.text || (t.pending && !t.error ? <span className="muted">{turns[i - 1]?.role === "user" && (turns[i - 1] as { photos?: Shown[] }).photos?.length ? "Reading your photo… this can take up to a minute." : "Looking into it…"}</span> : null)}
              {t.error && <p className="error">{t.error}</p>}
              {t.proposals.map((p, j) => (
                <Docket key={j} proposal={p} locationId={locationId} onDone={onChanged} />
              ))}
            </div>
          )
        )}
        <div ref={endRef} />
      </div>

      <form
        className={`composer ${photosPath ? "has-attach" : ""}`}
        onSubmit={(e) => {
          e.preventDefault();
          void send(input, photos);
        }}
        onDragOver={(e) => photosPath && e.preventDefault()}
        onDrop={(e) => {
          if (!photosPath) return;
          e.preventDefault();
          attach(e.dataTransfer.files);
        }}
      >
        {photos.length > 0 && (
          <div className="composer-photos">
            {photos.map((p, i) => (
              <span key={p.url} className="composer-photo">
                {p.pdf ? <span className="chat-file">PDF · {p.file.name}</span> : <img src={p.url} alt={p.file.name} />}
                <button type="button" aria-label={`Remove ${p.file.name}`} onClick={() => setPhotos(photos.filter((_, j) => j !== i))}>×</button>
              </span>
            ))}
          </div>
        )}
        {photoError && <p className="small error composer-photos" role="alert">{photoError}</p>}
        {photosPath && (
          <>
            <input ref={fileRef} type="file" accept="image/*,application/pdf" multiple hidden onChange={(e) => attach(e.target.files)} />
            <button type="button" className="composer-attach" aria-label="Attach a photo or PDF" title="Attach an invoice, receipt or other photo"
              disabled={busy} onClick={() => fileRef.current?.click()}>
              <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M4 8h3l1.6-2.5h6.8L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1Z" /><circle cx="12" cy="13" r="3.6" />
              </svg>
            </button>
          </>
        )}
        <textarea
          ref={inputRef}
          className="textarea"
          rows={1}
          placeholder={placeholder}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void send(input, photos);
            }
          }}
          onPaste={(e) => { if (photosPath && e.clipboardData.files.length) { e.preventDefault(); attach(e.clipboardData.files); } }}
        />
        <button className="btn primary" disabled={busy || (!input.trim() && !photos.length)}>
          Send
        </button>
        {(allowDeep || shareLocation) && (
          <div className="composer-opts">
            {allowDeep && (
              <label className="check">
                <input type="checkbox" checked={deep} onChange={(e) => setDeep(e.target.checked)} />
                Deep analysis (slower, for why and what-if)
              </label>
            )}
            {shareLocation && (
              <label className="check">
                <input
                  type="checkbox"
                  checked={position !== null}
                  onChange={(e) => (e.target.checked ? askForPosition() : setPosition(null))}
                />
                Use my current location
              </label>
            )}
          </div>
        )}
      </form>
    </div>
  );
}
