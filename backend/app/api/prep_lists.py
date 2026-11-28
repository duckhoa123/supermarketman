"""Prep lists (Menu → Prep items → Prep list): count the prep on hand, get what to make for a day from sales, send
the list to someone, and tick it off. The sender hears when it's all done."""

from datetime import date, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import AuthUser, current_user
from app.db import get_session
from app.models import Item, Location, OrgMember, PrepList, User, utcnow
from app.services import inventory as inv
from app.services import prep_lists as svc
from app.services.alerts import create_alert
from app.tenancy import require_location, user_role

router = APIRouter(prefix="/locations/{location_id}", tags=["prep-lists"])

UNIT = {"l": "L"}


def _unit(u: str | None) -> str:
    return UNIT.get(u or "", u or "each")


def _day_label(d: date) -> str:
    return f"{d.strftime('%a')} {d.day} {d.strftime('%b')}"


async def _names(session: AsyncSession, ids: set) -> dict[str, str]:
    ids = {i for i in ids if i}
    if not ids:
        return {}
    return {u.id: (u.name or u.email.split("@")[0]) for u in await session.scalars(select(User).where(User.id.in_(ids)))}


@router.get("/team")
async def team(location: Location = Depends(require_location), session: AsyncSession = Depends(get_session)):
    """Everyone at the restaurant, to send a prep list to."""
    rows = await session.execute(select(User, OrgMember.role).join(OrgMember, OrgMember.user_id == User.id)
                                 .where(OrgMember.org_id == location.org_id))
    people = [{"id": u.id, "name": u.name or u.email.split("@")[0], "email": u.email, "role": role} for u, role in rows]
    return {"team": sorted(people, key=lambda p: p["name"].lower())}


@router.get("/prep-lists/plan")
async def prep_plan(day: date | None = None, location: Location = Depends(require_location),
                    session: AsyncSession = Depends(get_session)):
    """Every prep item and how much `day` (tomorrow, by default) is expected to use, from sales."""
    return await svc.plan(session, location, day or inv.local_today(location) + timedelta(days=1))


class PrepLineIn(BaseModel):
    item_id: str
    qty: float = Field(ge=0, le=1_000_000)
    on_hand: float | None = Field(default=None, ge=0, le=1_000_000)
    forecast: float | None = Field(default=None, ge=0, le=1_000_000)


class PrepListIn(BaseModel):
    for_day: date
    assigned_to: str | None = None
    note: str | None = Field(default=None, max_length=1000)
    lines: list[PrepLineIn] = Field(min_length=1, max_length=300)


def _out(p: PrepList, names: dict[str, str]) -> dict:
    lines = p.lines or []
    return {"id": p.id, "for_day": p.for_day.isoformat(), "status": p.status, "note": p.note,
            "created_by": p.created_by, "created_by_name": names.get(p.created_by or ""),
            "assigned_to": p.assigned_to, "assigned_to_name": names.get(p.assigned_to or ""),
            "created_at": p.created_at.isoformat(), "completed_at": p.completed_at.isoformat() if p.completed_at else None,
            "completed_by_name": names.get(p.completed_by or ""),
            "done": sum(1 for ln in lines if ln.get("done")), "total": len(lines),
            "lines": [{**ln, "done_by_name": names.get(ln.get("done_by") or "")} for ln in lines]}


async def _list_names(session: AsyncSession, lists: list[PrepList]) -> dict[str, str]:
    ids = set()
    for p in lists:
        ids |= {p.created_by, p.assigned_to, p.completed_by} | {ln.get("done_by") for ln in p.lines or []}
    return await _names(session, ids)


@router.post("/prep-lists")
async def create_prep_list(body: PrepListIn, location: Location = Depends(require_location),
                           user: AuthUser = Depends(current_user), session: AsyncSession = Depends(get_session)):
    """Make a prep list for a day and send it to someone on the team (they're told)."""
    if body.assigned_to and await user_role(session, body.assigned_to, location) is None:
        raise HTTPException(422, "Send it to someone on your team")
    ids = [ln.item_id for ln in body.lines]
    items = {i.id: i for i in await session.scalars(select(Item).where(Item.location_id == location.id,
                                                                       Item.id.in_(ids)))}
    lines, seen = [], set()
    for ln in body.lines:
        item = items.get(ln.item_id)
        if item is None or not inv.is_prep(item) or item.id in seen or ln.qty <= 0:
            continue
        seen.add(item.id)
        lines.append({"item_id": item.id, "name": item.name, "unit": item.unit, "batch_qty": item.batch_qty,
                      "on_hand": ln.on_hand, "forecast": ln.forecast,
                      "suggested": svc.suggest(ln.forecast or 0.0, ln.on_hand, item.unit) if ln.forecast is not None
                      else None, "qty": ln.qty, "done": False, "done_by": None, "done_at": None})
    if not lines:
        raise HTTPException(422, "Add at least one prep item with an amount to make")
    p = PrepList(location_id=location.id, for_day=body.for_day, created_by=user.id,
                 assigned_to=body.assigned_to or None, note=(body.note or "").strip() or None, lines=lines)
    session.add(p)
    await session.flush()
    names = await _names(session, {user.id, p.assigned_to})
    if p.assigned_to and p.assigned_to != user.id:
        await create_alert(session, location, kind="prep_list", for_user=p.assigned_to,
                           title=f"{names.get(user.id, 'Someone')} sent you a prep list for {_day_label(p.for_day)}",
                           body=", ".join(f"{ln['name']} {ln['qty']:g} {_unit(ln['unit'])}" for ln in lines[:6])
                           + (f" and {len(lines) - 6} more" if len(lines) > 6 else "") + (f". {p.note}" if p.note else "."),
                           data={"prep_list_id": p.id, "link": f"/menu-items?kind=prep&view=list&list={p.id}"},
                           dedupe_key=f"prep_list:{p.id}", channels=["push"])
    await session.commit()
    return _out(p, names)


@router.get("/prep-lists")
async def list_prep_lists(limit: int = Query(30, ge=1, le=100), location: Location = Depends(require_location),
                          user: AuthUser = Depends(current_user), session: AsyncSession = Depends(get_session)):
    """Lists sent to me or by me; an owner or manager sees every list."""
    q = select(PrepList).where(PrepList.location_id == location.id)
    if await user_role(session, user.id, location) not in ("owner", "manager"):
        q = q.where(or_(PrepList.assigned_to == user.id, PrepList.created_by == user.id, PrepList.assigned_to.is_(None)))
    lists = list(await session.scalars(q.order_by(PrepList.created_at.desc()).limit(limit)))
    names = await _list_names(session, lists)
    return {"lists": [_out(p, names) for p in lists], "me": user.id}


async def _get(session: AsyncSession, location: Location, list_id: str) -> PrepList:
    p = await session.get(PrepList, list_id)
    if p is None or p.location_id != location.id:
        raise HTTPException(404, "Prep list not found")
    return p


@router.get("/prep-lists/{list_id}")
async def get_prep_list(list_id: str, location: Location = Depends(require_location),
                        session: AsyncSession = Depends(get_session)):
    p = await _get(session, location, list_id)
    return _out(p, await _list_names(session, [p]))


class TickIn(BaseModel):
    item_id: str
    done: bool = True


@router.post("/prep-lists/{list_id}/tick")
async def tick(list_id: str, body: TickIn, location: Location = Depends(require_location),
               user: AuthUser = Depends(current_user), session: AsyncSession = Depends(get_session)):
    """Tick a prep item off (or untick it). When the last one is ticked, the person who sent the list is told."""
    p = await _get(session, location, list_id)
    lines = [dict(ln) for ln in p.lines or []]
    line = next((ln for ln in lines if ln["item_id"] == body.item_id), None)
    if line is None:
        raise HTTPException(404, "That item isn't on this list")
    line["done"] = body.done
    line["done_by"], line["done_at"] = (user.id, utcnow().isoformat()) if body.done else (None, None)
    p.lines = lines
    finished = all(ln.get("done") for ln in lines)
    if finished and p.status != "done":
        p.status, p.completed_at, p.completed_by = "done", utcnow(), user.id
        if p.created_by and p.created_by != user.id:
            who = (await _names(session, {user.id})).get(user.id, "Someone")
            await create_alert(session, location, kind="prep_done", for_user=p.created_by,
                               title=f"{who} finished the prep list for {_day_label(p.for_day)}",
                               body=(f"All {len(lines)} items prepped: " if len(lines) > 1 else "Prepped: ")
                               + ", ".join(ln["name"] for ln in lines[:6]) + (" and more." if len(lines) > 6 else "."),
                               data={"prep_list_id": p.id, "link": f"/menu-items?kind=prep&view=list&list={p.id}"},
                               dedupe_key=f"prep_done:{p.id}", channels=["push"])
    elif not finished and p.status == "done":
        p.status, p.completed_at, p.completed_by = "open", None, None
    await session.commit()
    return _out(p, await _list_names(session, [p]))


@router.delete("/prep-lists/{list_id}")
async def delete_prep_list(list_id: str, location: Location = Depends(require_location),
                           user: AuthUser = Depends(current_user), session: AsyncSession = Depends(get_session)):
    """The person who made a list (or an owner or manager) can delete it."""
    p = await _get(session, location, list_id)
    if p.created_by != user.id and await user_role(session, user.id, location) not in ("owner", "manager"):
        raise HTTPException(403, "Only the person who made this list, or a manager, can delete it")
    await session.delete(p)
    await session.commit()
    return {"ok": True}
