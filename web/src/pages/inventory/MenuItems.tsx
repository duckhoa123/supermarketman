import { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import FilterBar, { applyFilters, type Condition, type FilterField } from "../../components/FilterBar";
import { ItemDialog, Dialog } from "../../components/PosDialogs";
import { pctClass, RecipeEditor } from "../../components/RecipeEditor";
import { useApp } from "../../context";
import MenuImport from "../../components/MenuImport";
import NewPrep from "../../components/NewPrep";
import RecipeView from "../../components/RecipeView";
import PrepListPanel from "./PrepList";
import { useApi } from "../../hooks";
import { API_URL, api, type InventoryItem } from "../../lib/api";
import { money, qty, type MenuCost, type OnHand, type PrepCost, type RecipeReport } from "../../lib/inventory";

const yesNo = (b: boolean) => (b ? "Yes" : "No");
const statusLabel = (s?: string) => (s === "development" ? "In development" : "Active");

/** What you sell: every dish with its price, recipe, plate cost, food cost % and margin. Add, edit and delete
 * dishes (in Clover too, when it's connected), and open each dish's recipe. */
/** 20 → "20 min", 240 → "4 h", 90 → "1 h 30 min" */
const minutes = (m: number) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`);
const CLOCK = (
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
    <circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" />
  </svg>
);
const BOWL = (
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M3 12h18a9 9 0 0 1-18 0Z" /><path d="M9 8c0-1.5 1-2 1-3.5M13 8c0-1.5 1-2 1-3.5" /><path d="M9 21h6" />
  </svg>
);

export default function MenuItems() {
  const { location } = useApp();
  const base = `/locations/${location.id}`;
  const report = useApi<RecipeReport>(`${base}/recipes`);
  const inv = useApi<{ items: InventoryItem[] }>(`${base}/inventory`);
  const onHand = useApi<OnHand>(`${base}/inventory/on-hand`);
  const pos = useApi<{ pos: string | null }>(`${base}/pos-write`);
  const [search, setSearch] = useState("");
  // Filters, like the Inventory items tab: one set per kind, kept on this device.
  const filterKey = (k: string) => `pass.menu.filters.${k}.${location.id}`;
  const load = (k: string) => { try { return JSON.parse(localStorage.getItem(filterKey(k)) || "[]") as Condition[]; } catch { return []; } };
  const [menuConds, setMenuConds] = useState<Condition[]>(() => load("menu"));
  const [prepConds, setPrepConds] = useState<Condition[]>(() => load("prep"));
  const keep = (k: string, c: Condition[]) => { try { localStorage.setItem(filterKey(k), JSON.stringify(c)); } catch { /* storage blocked */ } };
  const [editing, setEditing] = useState<InventoryItem | "new" | null>(null);
  const [recipeFor, setRecipeFor] = useState<string | null>(null);
  const [settings, setSettings] = useState(false);
  const [importing, setImporting] = useState(false);
  const [viewing, setViewing] = useState<string | null>(null);
  // Menu items, or prep items (their cards, or the prep list): in the address, so alerts can link straight there.
  const [params, setParams] = useSearchParams();
  const kind: "menu" | "prep" = params.get("kind") === "prep" ? "prep" : "menu";
  const prepView: "items" | "list" = params.get("view") === "list" ? "list" : "items";
  const setKind = (k: "menu" | "prep") => setParams(k === "prep" ? { kind: "prep" } : {});
  const setPrepView = (v: "items" | "list") => setParams(v === "list" ? { kind: "prep", view: "list" } : { kind: "prep" });
  const [newPrep, setNewPrep] = useState(false);
  const [notice, setNotice] = useState("");

  const byId = useMemo(() => Object.fromEntries((inv.data?.items ?? []).map((i) => [i.id, i])), [inv.data]);
  const categories = useMemo(() => Array.from(new Set((inv.data?.items ?? []).map((i) => i.category).filter(Boolean) as string[])).sort(), [inv.data]);
  const menuFields = useMemo<FilterField<MenuCost>[]>(() => [
    { key: "name", label: "Name", type: "text", get: (r) => r.name },
    { key: "category", label: "Category", type: "choice", get: (r) => r.category,
      options: Array.from(new Set((report.data?.menu ?? []).map((r) => r.category).filter(Boolean) as string[])).sort() },
    { key: "status", label: "Status", type: "choice", get: (r) => statusLabel(r.recipe_status), options: ["Active", "In development"] },
    { key: "recipe", label: "Has a recipe", type: "choice", get: (r) => yesNo(r.has_recipe), options: ["Yes", "No"] },
    { key: "over", label: "Over target", type: "choice", get: (r) => yesNo(r.over_target), options: ["Yes", "No"] },
    { key: "price", label: "Price", type: "number", prefix: "$", get: (r) => r.price_cents / 100 },
    { key: "plate", label: "Plate cost", type: "number", prefix: "$", get: (r) => (r.plate_cost_cents == null ? null : r.plate_cost_cents / 100) },
    { key: "pct", label: "Food cost %", type: "number", get: (r) => r.food_cost_pct },
    { key: "minutes", label: "Cook time (min)", type: "number", get: (r) => r.prep_minutes ?? null },
    { key: "sold", label: "Sold in 30 days", type: "number", get: (r) => r.sold_30d },
  ], [report.data]);
  const prepFields = useMemo<FilterField<PrepCost>[]>(() => [
    { key: "name", label: "Name", type: "text", get: (r) => r.name },
    { key: "category", label: "Category", type: "choice", get: (r) => r.category ?? null,
      options: Array.from(new Set((report.data?.prep ?? []).map((r) => r.category).filter(Boolean) as string[])).sort() },
    { key: "status", label: "Status", type: "choice", get: (r) => statusLabel(r.recipe_status), options: ["Active", "In development"] },
    { key: "recipe", label: "Has a recipe", type: "choice", get: (r) => yesNo(r.has_recipe), options: ["Yes", "No"] },
    { key: "minutes", label: "Cook time (min)", type: "number", get: (r) => r.prep_minutes ?? null },
  ], [report.data]);
  const q = search.trim().toLowerCase();
  const rows = useMemo(() => applyFilters((report.data?.menu ?? []).filter((r) => !q || r.name.toLowerCase().includes(q)), menuFields, menuConds)
    .sort((a, b) => b.sold_30d - a.sold_30d || a.name.localeCompare(b.name)), [report.data, q, menuFields, menuConds]);
  const preps = useMemo(() => applyFilters((report.data?.prep ?? []).filter((r) => !q || r.name.toLowerCase().includes(q)), prepFields, prepConds)
    .sort((a, b) => a.name.localeCompare(b.name)), [report.data, q, prepFields, prepConds]);

  async function reload() {
    await Promise.all([report.reload(), inv.reload(), onHand.reload()]);
  }

  async function remove(list: InventoryItem[]) {
    if (!list.length) return;
    const p = pos.data?.pos;
    const fromPos = p ? list.filter((i) => i.provider === p).length : 0;
    const what = list.length === 1 ? `“${list[0].name}”` : `${list.length} items`;
    const where = fromPos ? ` They're deleted in ${p![0].toUpperCase()}${p!.slice(1)} too.` : "";
    if (!window.confirm(`Delete ${what}?${where} Past sales keep their history. This can't be undone.`)) return;
    try {
      const r = await api<{ deleted: number; failed: { name: string; error: string }[] }>(
        `${base}/items/delete`, { method: "POST", body: { ids: list.map((i) => i.id) } });
      setNotice(`Deleted ${r.deleted} item${r.deleted === 1 ? "" : "s"}.`
        + (r.failed.length ? ` Not deleted: ${r.failed.map((f) => f.name).join(", ")} (${r.failed[0].error})` : ""));
      setEditing(null);
      await reload();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Couldn't delete.");
    }
  }

  if (report.error) return <p className="error">{report.error}</p>;
  if (!report.data) return <p className="muted">Loading…</p>;
  const d = report.data;

  return (
    <div className="stack">
      <div className="figures">
        <div className="figure"><div className="label">Dishes with a recipe</div><div className="value">{d.with_recipe}<span className="small muted"> / {d.menu.length}</span></div>
          <div className="small muted">{d.todo.length ? `${d.todo.length} selling dish${d.todo.length === 1 ? "" : "es"} without one` : "every seller is costed"}</div></div>
        <div className="figure"><div className="label">Theoretical food cost</div>
          <div className={`value ${pctClass(d.theoretical_pct, d.target_food_cost_pct)}`}>{d.theoretical_pct != null ? `${d.theoretical_pct}%` : "–"}</div>
          <div className="small muted">target {d.target_food_cost_pct}% · last 30 days' sales</div></div>
        <div className="figure"><div className="label">Over target</div><div className={`value ${d.over_target ? "error" : ""}`}>{d.over_target}</div>
          <div className="small muted">dishes above their target %</div></div>
      </div>
      {notice && <p className="notice small">{notice}</p>}
      {importing && (
        <MenuImport base={base} stock={onHand.data?.items ?? []} onClose={() => { setImporting(false); void reload(); }}
          onDone={(message) => { setImporting(false); setNotice(message); void reload(); }} />
      )}

      <div className="seg kind-seg" role="tablist" aria-label="Show">
        <button role="tab" aria-selected={kind === "menu"} className={kind === "menu" ? "on" : ""} onClick={() => setKind("menu")}>Menu items <b>{d.menu.length}</b></button>
        <button role="tab" aria-selected={kind === "prep"} className={kind === "prep" ? "on" : ""} onClick={() => setKind("prep")}>Prep items <b>{d.prep.length}</b></button>
      </div>

      {kind === "prep" && (
        <div className="seg sub-seg" role="tablist" aria-label="Prep items">
          <button role="tab" aria-selected={prepView === "items"} className={prepView === "items" ? "on" : ""} onClick={() => setPrepView("items")}>Prep items</button>
          <button role="tab" aria-selected={prepView === "list"} className={prepView === "list" ? "on" : ""} onClick={() => setPrepView("list")}>Prep list</button>
        </div>
      )}
      {kind === "prep" && prepView === "list" && <PrepListPanel />}

      {kind === "prep" && prepView === "items" && (
        <>
          <div className="spread inv-toolbar">
            <FilterBar fields={prepFields} conditions={prepConds} onChange={(c) => { setPrepConds(c); keep("prep", c); }}>
              <input className="input fb-search" placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} />
            </FilterBar>
            <div className="row">
              <button className="btn primary" onClick={() => setNewPrep(true)}>+ New prep item</button>
            </div>
          </div>
          {newPrep && (
            <div className="panel" style={{ padding: 14 }}>
              <NewPrep base={base} onCancel={() => setNewPrep(false)}
                onCreated={(item) => { setNewPrep(false); void reload(); setRecipeFor(item.id); }} />
            </div>
          )}
          <div className="dish-grid">
            {preps.map((pr) => (
              <button key={pr.id} className="dish-card" onClick={() => setViewing(pr.id)}>
                <div className="dish-photo">
                  {d.logo_path ? <img src={`${API_URL}${d.logo_path}`} alt="" loading="lazy" />
                    : <span className="dish-initial" aria-hidden>{pr.name.trim().charAt(0).toUpperCase()}</span>}
                </div>
                <div className="dish-body">
                  <span className="dish-pill">{pr.category && pr.category.toLowerCase() !== "prep" ? `${pr.category} · ` : ""}Prep item{pr.recipe_status === "development" ? " · In development" : ""}</span>
                  <h3 className="dish-name">{pr.name}</h3>
                  <p className="dish-desc">{pr.description || (pr.has_recipe ? `${pr.ingredients} ingredient${pr.ingredients === 1 ? "" : "s"}` : "No recipe yet")}</p>
                </div>
                <div className="dish-foot">
                  <span className="dish-fact">{CLOCK}{pr.prep_minutes ? minutes(pr.prep_minutes) : <span className="faint">– min</span>}</span>
                  <span className="dish-fact">{BOWL}Yield {qty(pr.batch_qty)} {pr.unit === "l" ? "L" : pr.unit ?? ""}</span>
                  <span>{pr.recipe_status === "development" ? "In development" : "Active"}</span>
                </div>
              </button>
            ))}
          </div>
          {preps.length === 0 && !newPrep && <p className="empty">{d.prep.length ? "No prep items match." : "No prep items yet. Add your broths, sauces and doughs: made in the kitchen with their own recipe, and used in menu items."}</p>}
        </>
      )}

      {kind === "menu" && <>
      <div className="spread inv-toolbar">
        <FilterBar fields={menuFields} conditions={menuConds} onChange={(c) => { setMenuConds(c); keep("menu", c); }}>
          <input className="input fb-search" placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} />
        </FilterBar>
        <div className="row">
          <button className="btn" onClick={() => setSettings(true)} title="Food cost targets and how ingredients are costed">⚙ Cost settings</button>
          <button className="btn" onClick={() => setImporting(true)} title="Add new menu items and their recipes from your menu">✨ Import menu</button>
          <button className="btn primary" onClick={() => setEditing("new")}>+ Add item</button>
        </div>
      </div>

      <p className="small muted" style={{ margin: 0 }}>{rows.length} menu item{rows.length === 1 ? "" : "s"}</p>
      <div className="dish-grid">
        {rows.map((r) => (
          <button key={r.id} className={`dish-card ${r.over_target ? "is-over" : ""}`} onClick={() => setViewing(r.id)}>
            <div className="dish-photo">
              {d.logo_path ? <img src={`${API_URL}${d.logo_path}`} alt="" loading="lazy" />
                : <span className="dish-initial" aria-hidden>{r.name.trim().charAt(0).toUpperCase()}</span>}
            </div>
            <div className="dish-body">
              <span className="dish-pill">{r.category || "Menu"} · Menu item{r.recipe_status === "development" ? " · In development" : ""}</span>
              <h3 className="dish-name">{r.name}</h3>
              <p className="dish-desc">{r.description || " "}</p>
            </div>
            <div className="dish-foot">
              <span className="dish-fact">{CLOCK}{r.prep_minutes ? minutes(r.prep_minutes) : <span className="faint">– min</span>}</span>
              <span>{money(r.price_cents)}</span>
              <span className={r.food_cost_pct != null ? pctClass(r.food_cost_pct, r.target_pct) : "muted"}>
                {r.food_cost_pct != null ? `${r.food_cost_pct}% cost` : r.has_recipe ? "Recipe set" : "No recipe"}
              </span>
            </div>
          </button>
        ))}
      </div>
      {rows.length === 0 && <p className="empty">{d.menu.length ? "No menu items match." : "No menu items yet. Import your menu or add one."}</p>}

      </>}

      {viewing && (
        <RecipeView base={base} itemId={viewing} onClose={() => setViewing(null)}
          onEdit={() => { setRecipeFor(viewing); setViewing(null); }} />
      )}

      {editing && (
        <ItemDialog locationId={location.id} item={editing === "new" ? null : editing} categories={categories}
          pos={pos.data?.pos ?? null} onClose={() => setEditing(null)} onDelete={(i) => void remove([i])}
          onDone={(m) => { setEditing(null); setNotice(m); void reload(); }} />
      )}
      {recipeFor && onHand.data && (
        <RecipeEditor base={base} itemId={recipeFor} stock={onHand.data.items} onClose={() => setRecipeFor(null)} categories={categories}
          onDelete={byId[recipeFor] ? () => { const it = byId[recipeFor]; setRecipeFor(null); void remove([it]); } : undefined}
          onSaved={(m) => { setRecipeFor(null); setNotice(m); void reload(); }} />
      )}
      {settings && (
        <CostSettings base={base} food={d.target_food_cost_pct} drinks={d.target_beverage_cost_pct}
          method={onHand.data?.cost_method ?? "average"} onClose={() => setSettings(false)}
          onDone={() => { setSettings(false); void reload(); }} />
      )}
    </div>
  );
}

function CostSettings({ base, food, drinks, method, onClose, onDone }: {
  base: string; food: number; drinks: number; method: "average" | "last"; onClose: () => void; onDone: () => void;
}) {
  const [f, setF] = useState({ food: String(food), drinks: String(drinks), method });
  const [error, setError] = useState("");
  async function save() {
    const a = Number(f.food), b = Number(f.drinks);
    if (!(a >= 5 && a <= 90) || !(b >= 5 && b <= 90)) return setError("Targets are a % between 5 and 90.");
    try {
      await api(`${base}/inventory/settings`, { method: "PUT", body: { target_food_cost_pct: a, target_beverage_cost_pct: b, cost_method: f.method } });
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save.");
    }
  }
  return (
    <Dialog title="Cost settings" onClose={onClose} narrow
      footer={<div className="row" style={{ marginLeft: "auto" }}><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={() => void save()}>Save</button></div>}>
      <label className="spread"><span className="tip" tabIndex={0} data-tip="Food cost % to aim for on food. A dish can have its own target in its recipe.">Food target</span>
        <span className="row" style={{ gap: 4 }}><input className="input num-in" inputMode="decimal" value={f.food} onChange={(e) => setF({ ...f, food: e.target.value })} />%</span></label>
      <label className="spread"><span className="tip" tabIndex={0} data-tip="For dishes in a drinks category (beer, wine, coffee…)">Drinks target</span>
        <span className="row" style={{ gap: 4 }}><input className="input num-in" inputMode="decimal" value={f.drinks} onChange={(e) => setF({ ...f, drinks: e.target.value })} />%</span></label>
      <label className="spread"><span className="tip" tabIndex={0} data-tip="Weighted average mixes each delivery's price into the cost. Latest price uses the last invoice.">Cost ingredients at</span>
        <select className="select" style={{ width: "auto" }} value={f.method} onChange={(e) => setF({ ...f, method: e.target.value as "average" | "last" })}>
          <option value="average">Weighted average</option>
          <option value="last">Latest invoice price</option>
        </select></label>
      {error && <p className="small error">{error}</p>}
    </Dialog>
  );
}
