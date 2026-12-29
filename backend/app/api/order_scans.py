"""Scan customer order receipts into orders, for when the POS can't send them (e.g. Clover is disconnected)."""

from datetime import date

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth import AuthUser, current_user
from app.config import get_settings
from app.db import get_session
from app.models import Location, OrderScan
from app.services import order_scans
from app.services.receiving import ReceivingError
from app.tenancy import require_location

router = APIRouter(prefix="/locations/{location_id}", tags=["order scans"])


async def _scan(session: AsyncSession, location: Location, scan_id: str) -> OrderScan:
    scan = await session.get(OrderScan, scan_id)
    if scan is None or scan.location_id != location.id:
        raise HTTPException(404, "Scan not found")
    return scan


@router.post("/order-scans")
async def upload_receipt(file: UploadFile = File(...), location: Location = Depends(require_location),
                         user: AuthUser = Depends(current_user), session: AsyncSession = Depends(get_session)):
    """Upload a photo or PDF of one or more customer receipts. They're read in the background (usually under a
    minute)."""
    data = await file.read(int(get_settings().invoice_max_mb * 1024 * 1024) + 1)
    try:
        scan = await order_scans.create_scan(session, location, user.id, file.filename, file.content_type, data)
    except ReceivingError as exc:
        raise HTTPException(422, str(exc)) from exc
    return order_scans.scan_out(scan, location.currency)


@router.get("/order-scans")
async def list_scans(status: str | None = Query(None, pattern="^(processing|review|confirmed|failed|discarded)$"),
                     limit: int = Query(30, ge=1, le=100), location: Location = Depends(require_location),
                     session: AsyncSession = Depends(get_session)):
    stmt = select(OrderScan).where(OrderScan.location_id == location.id)
    stmt = stmt.where(OrderScan.status == status) if status else stmt.where(OrderScan.status != "discarded")
    rows = await session.scalars(stmt.order_by(OrderScan.created_at.desc()).limit(limit))
    return [order_scans.scan_out(s, location.currency) for s in rows]


@router.get("/order-scans/menu")
async def scan_menu(location: Location = Depends(require_location), session: AsyncSession = Depends(get_session)):
    """The menu items a receipt line can be matched to."""
    return [{"id": i.id, "name": i.name, "category": i.category, "price_cents": i.price_cents}
            for i in await order_scans.menu_items(session, location)]


@router.get("/order-scans/{scan_id}")
async def get_scan(scan_id: str, location: Location = Depends(require_location),
                   session: AsyncSession = Depends(get_session)):
    return order_scans.scan_out(await _scan(session, location, scan_id), location.currency)


@router.get("/order-scans/{scan_id}/file")
async def scan_file(scan_id: str, location: Location = Depends(require_location),
                    session: AsyncSession = Depends(get_session)):
    scan = await _scan(session, location, scan_id)
    data = (await session.execute(select(OrderScan.file_bytes).where(OrderScan.id == scan.id))).scalar_one()
    if not data:
        raise HTTPException(410, f"Receipt images are kept for {get_settings().invoice_file_days} days")
    return Response(content=data, media_type=scan.content_type or "application/octet-stream",
                    headers={"Cache-Control": "private, max-age=3600"})


class LineIn(BaseModel):
    name: str = Field(min_length=1, max_length=300)
    qty: float = Field(default=1, ge=-1000, le=1000)
    unit_price_cents: int = Field(default=0, ge=-10_000_000, le=10_000_000)
    total_cents: int = Field(default=0, ge=-100_000_000, le=100_000_000)
    item_id: str | None = Field(default=None, max_length=36)
    match: str | None = Field(default=None, max_length=40)


class OrderIn(BaseModel):
    key: str | None = Field(default=None, max_length=20)
    include: bool = True
    receipt_number: str | None = Field(default=None, max_length=60)
    pos_order_id: str | None = Field(default=None, max_length=60)
    day: date | None = None
    time: str | None = Field(default=None, pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    table: str | None = Field(default=None, max_length=50)
    employee: str | None = Field(default=None, max_length=200)
    guests: int | None = Field(default=None, ge=1, le=500)
    payment: str | None = Field(default=None, max_length=40)
    status: str = Field(default="paid", pattern="^(paid|open|refunded|void)$")
    lines: list[LineIn] = Field(default_factory=list, max_length=200)
    subtotal_cents: int | None = Field(default=None, ge=-100_000_000, le=100_000_000)
    discount_cents: int = Field(default=0, ge=0, le=100_000_000)
    tax_cents: int = Field(default=0, ge=-100_000_000, le=100_000_000)
    tip_cents: int = Field(default=0, ge=0, le=100_000_000)
    total_cents: int | None = Field(default=None, ge=-100_000_000, le=100_000_000)


class DraftIn(BaseModel):
    orders: list[OrderIn] = Field(max_length=100)


@router.put("/order-scans/{scan_id}")
async def edit_scan(scan_id: str, body: DraftIn, location: Location = Depends(require_location),
                    session: AsyncSession = Depends(get_session)):
    """Save corrections to the orders read off the receipts (all of them, as shown on the review)."""
    scan = await _scan(session, location, scan_id)
    orders = [{**o.model_dump(), "day": o.day.isoformat() if o.day else None} for o in body.orders]
    try:
        await order_scans.update_draft(session, location, scan, orders)
    except ReceivingError as exc:
        raise HTTPException(409, str(exc)) from exc
    return order_scans.scan_out(scan, location.currency)


@router.post("/order-scans/{scan_id}/confirm")
async def confirm_scan(scan_id: str, location: Location = Depends(require_location),
                       user: AuthUser = Depends(current_user), session: AsyncSession = Depends(get_session)):
    """Save the receipts kept as orders: they count in sales, reports and stock like POS orders."""
    scan = await _scan(session, location, scan_id)
    try:
        result = await order_scans.confirm(session, location, scan, user.id)
    except ReceivingError as exc:
        raise HTTPException(409, str(exc)) from exc
    return {**result, "scan": order_scans.scan_out(scan, location.currency)}


@router.post("/order-scans/{scan_id}/discard")
async def discard_scan(scan_id: str, location: Location = Depends(require_location),
                       session: AsyncSession = Depends(get_session)):
    scan = await _scan(session, location, scan_id)
    if scan.status == "confirmed":
        raise HTTPException(409, "These orders are already saved")
    scan.status = "discarded"
    await session.commit()
    return order_scans.scan_out(scan, location.currency)


@router.post("/order-scans/{scan_id}/retry")
async def retry_scan(scan_id: str, location: Location = Depends(require_location),
                     session: AsyncSession = Depends(get_session)):
    """Read a failed scan again."""
    from app.services.jobs import enqueue

    scan = await _scan(session, location, scan_id)
    if scan.status != "failed":
        raise HTTPException(409, "Only a scan that couldn't be read can be read again")
    scan.status, scan.error = "processing", None
    await enqueue(session, "read_receipts", {"scan_id": scan.id}, max_attempts=3)
    await session.commit()
    return order_scans.scan_out(scan, location.currency)
