"""Prep lists: how much of each prep item the kitchen should make for a day, from sales.

How much a day uses: each menu item's sales on the same weekday over the last 4 weeks (the days the restaurant
sold anything), averaged, run through the recipes down to every prep item, nested ones included (a dish's broth,
and the stock that broth is made from). Without any of those weekdays, every day in the last 4 weeks is used.
What to prep is that, less what's already on hand, rounded up a little.
"""

import math
from datetime import date, timedelta

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Item, ItemSalesDaily, Location
from app.services import inventory as inv

WEEKS = 4
WHOLE_UNITS = {"each", "portion", "portions", "dozen", "case", "box", "bag", "tray", "pan"}
DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]


def round_up(qty: float, unit: str | None) -> float:
    """What to prep, in amounts a cook would make: whole portions or pieces, else tenths (2.34 L → 2.4 L)."""
    if qty <= 1e-9:
        return 0.0
    if (unit or "each").lower() in WHOLE_UNITS:
        return float(math.ceil(qty - 1e-9))
    return math.ceil(qty * 10 - 1e-9) / 10


async def daily_sales(session: AsyncSession, location: Location, day: date) -> tuple[dict[str, float], str]:
    """Expected sales of each dish (by name, lower case) on `day`, and what that's based on."""
    today = inv.local_today(location)
    start = today - timedelta(days=WEEKS * 7)
    rows = list(await session.execute(select(ItemSalesDaily.day, ItemSalesDaily.name, ItemSalesDaily.qty).where(
        ItemSalesDaily.location_id == location.id, ItemSalesDaily.day >= start, ItemSalesDaily.day < today)))
    open_days = {d for d, _, _ in rows}
    same = {d for d in open_days if d.weekday() == day.weekday()}
    use = same or open_days
    if not use:
        return {}, "No sales in the last 4 weeks yet, so there's nothing to go on: enter amounts yourself."
    totals: dict[str, float] = {}
    for d, name, qty in rows:
        if d in use:
            key = (name or "").strip().lower()
            totals[key] = totals.get(key, 0.0) + float(qty or 0)
    n = len(use)
    basis = (f"Based on the last {n} {DAYS[day.weekday()]}{'s' if n != 1 else ''}' sales" if same
             else f"Based on the average day over the last {n} day{'s' if n != 1 else ''} of sales")
    return {k: v / n for k, v in totals.items()}, basis


async def plan(session: AsyncSession, location: Location, day: date) -> dict:
    """Every prep item, with how much `day` is expected to use (in its own unit)."""
    preps = sorted((i for i in await session.scalars(select(Item).where(
        Item.location_id == location.id, Item.active.is_(True), Item.batch_qty.is_not(None)))
        if inv.is_prep(i)), key=lambda i: i.name.lower())
    costing = await inv.load_costing(session, location)
    sales, basis = await daily_sales(session, location, day)
    use: dict[str, float] = {}
    for item in costing.items.values():
        if inv.is_prep(item) or not costing.has_recipe(item.id):
            continue
        sold = sales.get(item.name.strip().lower(), 0.0)
        if sold <= 0:
            continue
        for k, v in costing.prep_usage(item.id, sold).items():
            use[k] = use.get(k, 0.0) + v
    return {"day": day.isoformat(), "basis": basis, "items": [{
        "item_id": p.id, "name": p.name, "unit": p.unit, "batch_qty": p.batch_qty, "category": p.category,
        "has_recipe": costing.has_recipe(p.id), "forecast": round(use.get(p.id, 0.0), 3)} for p in preps]}


def suggest(forecast: float, on_hand: float | None, unit: str | None) -> float:
    return round_up(max(0.0, forecast - (on_hand or 0.0)), unit)
