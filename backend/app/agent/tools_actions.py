"""Things the Restaurant Manager can prepare in chat: menu items, inventory, waste, bookings, prep lists, and what's
on a photographed invoice or receipt.

None of these change anything. Each returns a proposal (a card with a button); the app then calls the same endpoint
its own screens use, with the person's own permissions.
"""

import uuid
from datetime import date, datetime, time, timedelta
from difflib import SequenceMatcher
from zoneinfo import ZoneInfo

from sqlalchemy import func, select

from app.db import sessionmaker
from app.models import ChatPhoto, InvoiceScan, Item, Location, OrderScan, OrgMember, User, utcnow
from app.money import fmt_money
from app.services import guests, inventory, order_scans, prep_lists, receiving
from app.tenancy import user_role

NAME = {"type": "string"}
ACTION_TOOLS: list[dict] = [
    {
        "name": "propose_menu_items",
        "description": "Prepare new menu items (dishes or drinks) to add, one or several (e.g. from a photo of a "
        "menu). Ask for the price if it wasn't given; never guess it.",
        "input_schema": {"type": "object", "properties": {"items": {"type": "array", "minItems": 1, "maxItems": 40,
            "items": {"type": "object", "properties": {
                "name": NAME, "price": {"type": "number", "minimum": 0, "description": "In dollars, e.g. 18.5"},
                "category": {"type": "string", "description": "A section of the menu, if known"}},
                "required": ["name", "price"]}}}, "required": ["items"]},
    },
    {
        "name": "propose_menu_item_change",
        "description": "Prepare a change to an existing menu item: its name, price or category.",
        "input_schema": {"type": "object", "properties": {
            "item_name": NAME, "new_name": NAME, "new_price": {"type": "number", "minimum": 0}, "new_category": NAME},
            "required": ["item_name"]},
    },
    {
        "name": "propose_inventory_item",
        "description": "Prepare a new inventory item (an ingredient or supply that's bought, not a dish). For a "
        "delivery with an invoice, read the invoice photo instead.",
        "input_schema": {"type": "object", "properties": {
            "name": NAME, "unit": {"type": "string", "description": "What it's counted in: " + ", ".join(inventory.UNITS)},
            "quantity": {"type": "number", "minimum": 0, "description": "On hand now, if known"},
            "cost_per_unit": {"type": "number", "minimum": 0, "description": "Dollars per unit, if known"},
            "category": {"type": "string", "description": "One of " + ", ".join(inventory.CATEGORIES)}},
            "required": ["name", "unit"]},
    },
    {
        "name": "propose_waste",
        "description": "Prepare a waste entry: something thrown out, dropped, sent back or given away. Approving it "
        "takes it out of stock.",
        "input_schema": {"type": "object", "properties": {
            "item_name": {"type": "string", "description": "An inventory item (not a dish)"},
            "quantity": {"type": "number", "exclusiveMinimum": 0}, "unit": NAME,
            "reason": {"type": "string", "enum": list(inventory.WASTE_REASONS)}, "note": NAME},
            "required": ["item_name", "quantity", "reason"]},
    },
    {
        "name": "propose_table_booking",
        "description": "Prepare a table booking at this restaurant (e.g. someone phoned). Needs a name, party size, "
        "day and time.",
        "input_schema": {"type": "object", "properties": {
            "name": NAME, "party_size": {"type": "integer", "minimum": 1, "maximum": 50},
            "day": {"type": "string", "description": "today, tomorrow, or YYYY-MM-DD"},
            "time": {"type": "string", "description": "24-hour HH:MM, local time"}, "phone": NAME, "notes": NAME},
            "required": ["name", "party_size", "day", "time"]},
    },
    {
        "name": "propose_prep_list",
        "description": "Prepare a prep list for a day (tomorrow by default): what to make of each prep item, from "
        "expected sales less what's on hand. Can be sent to one person on the team.",
        "input_schema": {"type": "object", "properties": {
            "day": {"type": "string", "description": "today, tomorrow, or YYYY-MM-DD"},
            "assign_to": {"type": "string", "description": "A team member's name or email"},
            "on_hand": {"type": "array", "description": "Prep already made, if they said", "items": {
                "type": "object", "properties": {"name": NAME, "quantity": {"type": "number", "minimum": 0}},
                "required": ["name", "quantity"]}},
            "amounts": {"type": "array", "description": "Exact amounts they asked for, instead of the suggestion",
                        "items": {"type": "object", "properties": {"name": NAME, "quantity": {"type": "number"}},
                                  "required": ["name", "quantity"]}},
            "note": NAME}},
    },
    {
        "name": "read_photo",
        "description": "Read a photo or PDF the person attached, line by line, and prepare it for their approval. "
        "supplier_invoice: a bill or delivery docket FROM a supplier TO the restaurant (adds stock and costs). "
        "customer_receipt: the restaurant's own receipt FOR a customer's order (adds a sale). Takes up to a minute.",
        "input_schema": {"type": "object", "properties": {
            "photo_id": {"type": "string", "description": "The id given with the attached photo"},
            "as": {"type": "string", "enum": ["supplier_invoice", "customer_receipt"]}},
            "required": ["photo_id", "as"]},
    },
]
ACTION_TOOL_NAMES = {t["name"] for t in ACTION_TOOLS}


def _error(msg: str) -> Exception:
    from app.agent.tools import ToolError  # tools.py imports this module

    return ToolError(msg)


def _clean(v, limit: int) -> str | None:
    return str(v).strip()[:limit] or None if v is not None else None


def _cents(v) -> int:
    return round(float(v) * 100)


def _unit(u: str | None) -> str:
    return "L" if u == "l" else u or "each"


def pick(rows: list, name: str, what: str, key=lambda r: r.name):
    """The one row a person means by `name`: the same name, the only one containing it, or a close spelling.
    Returns (row, None), or (None, candidates) when it could be several."""
    q = name.strip().lower()
    if not q:
        raise _error(f"Which {what}?")
    exact = [r for r in rows if key(r).strip().lower() == q]
    if exact:
        return exact[0], None
    hits = [r for r in rows if q in key(r).lower()]
    if not hits:
        hits = [r for r in rows if SequenceMatcher(None, q, key(r).strip().lower()).ratio() >= 0.8]
    if not hits:
        raise _error(f"There's no {what} called '{name}'. Closest names may differ: check with the person.")
    return (hits[0], None) if len(hits) == 1 else (None, [key(r) for r in hits[:8]])


def _day(value: str | None, loc: Location, default: int = 0) -> date:
    today = inventory.local_today(loc)
    if not value:
        return today + timedelta(days=default)
    return {"today": today, "tomorrow": today + timedelta(days=1)}.get(value.strip().lower()) or date.fromisoformat(value)


def _offer(ctx, proposal: dict, **extra) -> dict:
    ctx.proposals.append(proposal)
    return {"status": "awaiting_approval", "proposal": proposal, **extra}


async def execute(name: str, args: dict, ctx) -> dict:
    s, loc = ctx.session, ctx.location
    if name in ("propose_menu_items", "propose_menu_item_change", "propose_inventory_item") and \
            await user_role(s, ctx.user_id, loc) not in ("owner", "manager"):
        raise _error("Only an owner or manager can change the menu or add inventory items.")

    if name == "propose_menu_items":
        have = {i.name.strip().lower() for i in await order_scans.menu_items(s, loc)}
        items, already, seen = [], [], set()
        for row in args.get("items") or []:
            dish = _clean(row.get("name"), 127)
            if not dish or dish.lower() in seen:
                continue
            seen.add(dish.lower())
            if dish.lower() in have:
                already.append(dish)
                continue
            cents = _cents(row["price"])
            items.append({"name": dish, "price_cents": cents, "price": fmt_money(cents, loc.currency),
                          "category": _clean(row.get("category"), 100)})
        if not items:
            return {"status": "nothing_to_add", "already_on_menu": already}
        label = f"Add {items[0]['name']} to the menu" if len(items) == 1 else f"Add {len(items)} items to the menu"
        return _offer(ctx, {"kind": "menu_items", "menu_items": items, "label": label}, already_on_menu=already)

    if name == "propose_menu_item_change":
        item, several = pick(await order_scans.menu_items(s, loc), str(args.get("item_name", "")), "menu item")
        if several:
            return {"status": "ambiguous", "candidates": several}
        changes, shown = {}, []
        if _clean(args.get("new_name"), 127) and _clean(args["new_name"], 127) != item.name:
            changes["name"] = _clean(args["new_name"], 127)
            shown.append(f"Name: {item.name} → {changes['name']}")
        if args.get("new_price") is not None and _cents(args["new_price"]) != item.price_cents:
            changes["price_cents"] = _cents(args["new_price"])
            shown.append(f"Price: {fmt_money(item.price_cents, loc.currency)} → "
                         f"{fmt_money(changes['price_cents'], loc.currency)}")
        if _clean(args.get("new_category"), 100) and _clean(args["new_category"], 100) != item.category:
            changes["category"] = _clean(args["new_category"], 100)
            shown.append(f"Category: {item.category or 'none'} → {changes['category']}")
        if not changes:
            return {"status": "no_change", "item": item.name, "price": fmt_money(item.price_cents, loc.currency),
                    "category": item.category}
        return _offer(ctx, {"kind": "menu_item_change", "item_id": item.id, "item_name": item.name, "changes": changes,
                            "details": shown, "label": f"Change {item.name}"})

    if name == "propose_inventory_item":
        what = _clean(args.get("name"), 300)
        if not what:
            raise _error("What's it called?")
        unit = inventory.norm_unit(str(args.get("unit") or "each"))
        if await s.scalar(select(Item.id).where(Item.location_id == loc.id, func.lower(Item.name) == what.lower())):
            raise _error(f"There's already an item called {what}.")
        cost = args.get("cost_per_unit")
        body = {"name": what, "unit": unit, "qty": args.get("quantity"), "category": _clean(args.get("category"), 200),
                "unit_cost": round(float(cost) * 100, 4) if cost is not None else None}
        details = [f"Counted in {_unit(unit)}"]
        if body["qty"] is not None:
            details.append(f"On hand: {float(body['qty']):g} {_unit(unit)}")
        if cost is not None:
            details.append(f"Cost: {fmt_money(_cents(cost), loc.currency)} per {_unit(unit)}")
        if body["category"]:
            details.append(f"Category: {body['category']}")
        return _offer(ctx, {"kind": "inventory_item", "stock_item": body, "details": details,
                            "label": f"Add {what} to inventory"})

    if name == "propose_waste":
        stock = [i for i in await inventory.stock_items(s, loc, active_only=True) if not inventory.is_prep(i)]
        item, several = pick(stock, str(args.get("item_name", "")), "inventory item")
        if several:
            return {"status": "ambiguous", "candidates": several}
        qty, unit = float(args.get("quantity") or 0), inventory.norm_unit(args.get("unit") or item.unit or "each")
        if qty <= 0:
            raise _error("How much was thrown out?")
        amount = inventory.item_convert(qty, unit, item)
        if amount is None:
            raise _error(f"{item.name} is counted in {_unit(item.unit)}, not {unit}: ask how much that is.")
        reason = args.get("reason") if args.get("reason") in inventory.WASTE_REASONS else "other"
        details = [f"Reason: {inventory.WASTE_REASONS[reason]}"]
        if item.stock_qty is not None:
            details.append(f"Stock: {item.stock_qty:g} → {item.stock_qty - amount:g} {_unit(item.unit)}")
        note = _clean(args.get("note"), 500)
        if note:
            details.append(note)
        return _offer(ctx, {"kind": "waste", "item_id": item.id, "item_name": item.name, "details": details,
                            # client_id: pressing the button twice logs it once
                            "waste": {"item_id": item.id, "qty": qty, "unit": unit, "reason": reason, "note": note,
                                      "client_id": f"chat-{uuid.uuid4().hex[:16]}"},
                            "label": f"Log waste: {qty:g} {_unit(unit)} of {item.name}"})

    if name == "propose_table_booking":
        guest = _clean(args.get("name"), 200)
        if not guest:
            raise _error("Whose name is the booking under?")
        size = int(args.get("party_size") or 0)
        if not 1 <= size <= 50:
            raise _error("Party size must be between 1 and 50")
        day = _day(args.get("day"), loc)
        at = datetime.combine(day, time.fromisoformat(str(args.get("time", ""))), tzinfo=ZoneInfo(loc.timezone))
        if at < utcnow() - timedelta(minutes=15):
            raise _error("That time has already passed")
        free = await guests.seats_free(s, loc, at, size)
        when = f"{at:%a} {at.day} {at:%b}, {at.strftime('%I:%M %p').lstrip('0')}"
        details = [when, f"{size} {'person' if size == 1 else 'people'}"]
        phone, notes = _clean(args.get("phone"), 32), _clean(args.get("notes"), 1000)
        details += [x for x in (phone, notes) if x]
        if not free:
            details.append("⚠ This looks over your seating at that time")
        return _offer(ctx, {"kind": "table_booking", "details": details, "label": f"Book a table for {guest}",
                            "table_booking": {"name": guest, "party_size": size, "starts_at": at.isoformat(),
                                              "phone": phone, "notes": notes, "source": "phone" if phone else "staff"}},
                      seats_free=free)

    if name == "propose_prep_list":
        return await _prep_list(args, ctx)
    if name == "read_photo":
        return await _read_photo(args, ctx)
    raise _error(f"Unknown tool {name}")


async def _prep_list(args: dict, ctx) -> dict:
    s, loc = ctx.session, ctx.location
    day = _day(args.get("day"), loc, default=1)
    plan = await prep_lists.plan(s, loc, day)
    if not plan["items"]:
        raise _error("There are no prep items yet. They're added under Menu → Prep items.")

    def amounts(rows) -> dict[str, float]:
        out = {}
        for row in rows or []:
            found, several = pick(plan["items"], str(row.get("name", "")), "prep item", key=lambda r: r["name"])
            if several:
                raise _error(f"'{row['name']}' could be: {', '.join(several)}. Ask which one.")
            out[found["item_id"]] = float(row.get("quantity") or 0)
        return out

    on_hand, exact = amounts(args.get("on_hand")), amounts(args.get("amounts"))
    person = None
    if _clean(args.get("assign_to"), 200):
        people = list(await s.scalars(select(User).join(OrgMember, OrgMember.user_id == User.id)
                                      .where(OrgMember.org_id == loc.org_id)))
        person, several = pick(people, args["assign_to"], "team member", key=lambda u: u.name or u.email)
        if several:
            return {"status": "ambiguous", "candidates": several}
    lines = []
    for p in plan["items"]:
        have = on_hand.get(p["item_id"])
        qty = exact[p["item_id"]] if p["item_id"] in exact else \
            0.0 if exact else prep_lists.suggest(p["forecast"], have, p["unit"])
        if qty > 0:
            lines.append({"item_id": p["item_id"], "name": p["name"], "unit": _unit(p["unit"]), "qty": qty,
                          "on_hand": have, "forecast": p["forecast"]})
    if not lines:
        return {"status": "nothing_to_prep", "day": plan["day"], "basis": plan["basis"],
                "prep_items": [p["name"] for p in plan["items"]]}
    who = (person.name or person.email.split("@")[0]) if person else None
    label = f"Prep list for {day:%a} {day.day} {day:%b}" + (f", sent to {who}" if who else "")
    return _offer(ctx, {"kind": "prep_list", "label": label, "lines": lines, "details": [plan["basis"]] if not exact else [],
                        "prep_list": {"for_day": day.isoformat(), "assigned_to": person.id if person else None,
                                      "note": _clean(args.get("note"), 1000),
                                      "lines": [{k: ln[k] for k in ("item_id", "qty", "on_hand", "forecast")}
                                                for ln in lines]}},
                  on_hand_known=bool(on_hand), sent_to=who)


async def _read_photo(args: dict, ctx) -> dict:
    """Run the attached file through the same reader as Supplies → Deliveries or Orders → Scan receipts."""
    kind = "receipt" if args.get("as") == "customer_receipt" else "invoice"
    model, service, job = ((OrderScan, order_scans, "read_receipts") if kind == "receipt"
                           else (InvoiceScan, receiving, "read_invoice"))
    loc = ctx.location
    await ctx.session.commit()  # the reading below uses its own session, and takes a while
    async with sessionmaker()() as s:
        photo = await s.get(ChatPhoto, str(args.get("photo_id", "")))
        if photo is None or photo.location_id != loc.id or photo.user_id != ctx.user_id:
            raise _error("That photo isn't here any more. Ask the person to attach it again.")
        scan = await s.get(model, photo.scan_id) if photo.scan_id and photo.scan_kind == kind else None
        if scan is None or scan.status in ("failed", "discarded"):
            if photo.scan_id and photo.scan_kind != kind:  # read as the other kind first: drop that draft
                old = await s.get(InvoiceScan if kind == "receipt" else OrderScan, photo.scan_id)
                if old is not None and old.status in ("processing", "review", "failed"):
                    old.status = "discarded"
            data = (await s.execute(select(ChatPhoto.file_bytes).where(ChatPhoto.id == photo.id))).scalar_one()
            scan = await service.create_scan(s, await s.get(Location, loc.id), ctx.user_id, photo.file_name,
                                             photo.content_type, data, read_now=True)
            photo.scan_kind, photo.scan_id = kind, scan.id
            await s.commit()
            scan_id = scan.id
            await (receiving.handle_read_invoice if job == "read_invoice" else order_scans.handle_read_receipts)(
                s, {"scan_id": scan_id})
            scan = await s.get(model, scan_id, populate_existing=True)
        if scan.status == "confirmed":
            return {"status": "already_saved", "kind": kind}
        if scan.status != "review":
            return {"status": scan.status, "error": scan.error or "It's still being read. Try again in a minute."}
        proposal, result = (_receipt_card if kind == "receipt" else _invoice_card)(scan, loc)
    ctx.proposals.append(proposal)
    return {"status": "awaiting_approval", **result}


def _invoice_card(scan: InvoiceScan, loc: Location) -> tuple[dict, dict]:
    lines = [ln for ln in scan.lines or [] if ln.get("description")]
    goods = [ln for ln in lines if ln.get("kind", "item") == "item"]
    new = [ln.get("name") or ln["description"] for ln in goods if not ln.get("item_id")]
    # One tap only when every product has been received and matched before; anything else is checked on the review.
    ready = bool(goods) and not scan.warnings and all(ln.get("match") == "remembered" for ln in goods)
    total = scan.total_cents if scan.total_cents is not None else sum(int(ln.get("line_total_cents") or 0) for ln in lines)
    details = [x for x in (f"Invoice {scan.invoice_number}" if scan.invoice_number else None,
                           scan.invoice_date.isoformat() if scan.invoice_date else None,
                           f"Total {fmt_money(total, loc.currency)}") if x]
    if new:
        details.append(f"{len(new)} not in your inventory yet")
    shown = [{"name": ln.get("item_name") or ln.get("name") or ln["description"], "qty": ln.get("qty"),
              "unit": ln.get("unit"), "price": fmt_money(int(ln.get("line_total_cents") or 0), loc.currency)}
             for ln in lines]
    proposal = {"kind": "invoice_scan", "scan_id": scan.id, "ready": ready, "details": details, "lines": shown[:12],
                "more_lines": max(0, len(shown) - 12), "warnings": scan.warnings or [],
                "label": f"Delivery from {scan.supplier_name or 'a supplier'}: add to stock"}
    return proposal, {
        "supplier": scan.supplier_name, "details": details, "not_in_inventory": new[:20], "warnings": scan.warnings or [],
        "lines": [{**row, "price_change_pct": ln.get("change_pct")} for row, ln in zip(shown, lines, strict=True)][:40],
        "one_tap_ready": ready}


def _receipt_card(scan: OrderScan, loc: Location) -> tuple[dict, dict]:
    orders = scan.orders or []
    out = order_scans.scan_out(scan, loc.currency)
    warnings = [w for o in orders for w in o.get("warnings") or []]
    n = len(orders)
    source = "these receipts" if n != 1 else "this receipt"
    shown = [{"name": ln["name"], "qty": ln.get("qty"), "unit": None,
              "price": fmt_money(int(ln.get("total_cents") or 0), loc.currency)} for o in orders for ln in o["lines"]]
    details = [f"Total {out['total']}", *sorted({o["day"] for o in orders if o.get("day")})]
    proposal = {"kind": "receipt_scan", "scan_id": scan.id, "ready": not warnings, "details": details,
                "lines": shown[:12], "more_lines": max(0, len(shown) - 12), "warnings": warnings[:6],
                "label": f"Save {n} customer order{'s' if n != 1 else ''} from {source}"}
    return proposal, {"orders": n, "details": details, "lines": shown[:40], "warnings": warnings,
                      "one_tap_ready": not warnings}
