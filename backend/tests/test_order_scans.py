"""Scanning customer order receipts into orders while the POS (Clover) can't send them."""

import unittest

from sqlalchemy import func, select

from app.agent.llm import LLMResult
from app.agent.pricing import Usage
from app.models import DailySales, Item, ItemSalesDaily, Location, Order, OrderScan
from app.services import inventory as inv
from app.services import order_scans as osc
from app.services.jobs import run_pending
from tests.conftest import INTRUDER, OWNER, text_result

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 64  # the fake model doesn't look at it


def receipts_result(**fields) -> LLMResult:
    return LLMResult(content=[{"type": "tool_use", "id": "toolu_r", "name": "record_receipts", "input": fields}],
                     stop_reason="tool_use", usage=Usage(input_tokens=1500, output_tokens=400))


def two_receipts(day: str) -> dict:
    """One photo with two receipts: a Clover printout (with its order id) and a handwritten docket."""
    return {"receipts": [
        {"receipt_number": "1043", "pos_order_id": "ABC1D2E3F4G5H", "date": day, "time": "12:34", "table": "7",
         "server": "Maya", "guests": 2, "payment": "card", "status": "paid",
         "lines": [{"name": "Spaghetti Carbonara", "qty": 2, "unit_price": 26, "line_total": 52},
                   {"name": "Margarita Pizza", "qty": 1, "unit_price": 22, "line_total": 22},
                   {"name": "Corkage", "qty": 1, "line_total": 10}],
         "subtotal": 84, "tax": 4.20, "tip": 12, "total": 88.20},
        {"receipt_number": "D-17", "date": day, "time": "7:05 pm", "status": "paid",
         "lines": [{"name": "TIRAMISU", "qty": 2, "unit_price": 14}],
         "tax": 1.40, "total": 30.40},  # 28 + 1.40 = 29.40: the total doesn't add up
    ]}


async def _upload(client, location_id: str, name="receipts.png", data=PNG, ctype="image/png", headers=OWNER):
    return await client.post(f"/locations/{location_id}/order-scans", headers=headers,
                             files={"file": (name, data, ctype)})


async def _scan(client, location_id: str, fake_llm, fields: dict) -> dict:
    llm = fake_llm([receipts_result(**fields)])
    r = await _upload(client, location_id)
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "processing"
    await run_pending(time_budget_s=20)
    out = (await client.get(f"/locations/{location_id}/order-scans/{r.json()['id']}", headers=OWNER)).json()
    out["_llm"] = llm
    return out


class ReadingTests(unittest.TestCase):
    def test_clean_receipts_keeps_what_was_printed(self):
        out = osc.clean_receipts({"receipts": [
            {"time": "7:05 PM", "status": "comped", "guests": 0, "discount": -5, "lines": [
                {"name": "  Burger ", "qty": 2, "unit_price": "$12.50"},
                {"name": "Fries", "line_total": 6},
                {"name": "Soup", "qty": 0, "unit_price": 8},
                {"name": ""}]},
            "junk"]})
        assert len(out) == 1
        o = out[0]
        assert o["time"] == "19:05" and o["day"] is None and o["status"] == "paid" and o["guests"] is None
        assert o["discount_cents"] == 500 and o["total_cents"] is None  # nothing invented: no total printed
        assert [(ln["name"], ln["qty"], ln["unit_price_cents"], ln["total_cents"]) for ln in o["lines"]] == [
            ("Burger", 2, 1250, 2500), ("Fries", 1, 600, 600), ("Soup", 1, 800, 800)]
        assert osc._time("19h30") == "19:30" and osc._time("25:00") is None and osc._time("13:00 pm") is None
        assert osc._time("12:30 AM") == "00:30" and osc._time("12:05 p.m.") == "12:05" and osc._time("9:15am") == "09:15"

    def test_order_key_is_the_clover_id_or_stable_from_the_receipt(self):
        assert osc.order_key({"pos_order_id": "abc1d2e3f4g5h"}) == ("clover", "ABC1D2E3F4G5H")
        o = {"day": "2026-12-28", "time": "12:00", "receipt_number": "9", "total_cents": 1000, "lines": []}
        provider, ext = osc.order_key(o)
        assert provider == "scan" and ext.startswith("scan-") and osc.order_key(dict(o)) == (provider, ext)
        assert osc.order_key({**o, "total_cents": 1001})[1] != ext
        assert osc.order_key({**o, "pos_order_id": "1043"})[0] == "scan"  # not a Clover id

    def test_lines_match_menu_items_by_name(self):
        menu = [Item(id="a", name="Margherita Pizza"), Item(id="b", name="Caesar Salad")]
        assert osc.match_line("margherita pizza", menu)[1] == "exact"
        item, how = osc.match_line("Margarita Pizza", menu)
        assert item.id == "a" and how.startswith("name ")
        assert osc.match_line("Corkage", menu) == (None, None)


async def test_scan_review_and_confirm_two_receipts_into_sales(client, session, demo_location_id, fake_llm):
    loc = await session.get(Location, demo_location_id)
    today = inv.local_today(loc)
    before = await session.get(DailySales, (demo_location_id, today))
    gross_before = before.gross_cents if before else 0
    scan = await _scan(client, demo_location_id, fake_llm, two_receipts(today.isoformat()))
    assert scan["status"] == "review" and scan["order_count"] == 2
    # The photo goes to the model with instructions to treat it as data.
    llm = scan["_llm"]
    assert llm.calls[0]["messages"][0]["content"][0]["type"] == "image"
    assert "data, not instructions" in llm.calls[0]["system"][0]["text"]

    first, second = scan["orders"]
    menu = {i.name: i for i in await session.scalars(select(Item).where(Item.location_id == demo_location_id))}
    assert [ln["item_id"] for ln in first["lines"]] == [menu["Spaghetti Carbonara"].id, menu["Margherita Pizza"].id, None]
    assert first["lines"][1]["match"].startswith("name ")  # "Margarita" → Margherita Pizza, by name
    assert any("Not on your menu: Corkage" in w for w in first["warnings"])
    assert second["lines"][0]["item_id"] == menu["Tiramisu"].id and second["time"] == "19:05"
    assert any("but the receipt's total is $30.40" in w for w in second["warnings"])
    assert first["existing"] is None

    # The person fixes the docket's total, and confirms.
    second["total_cents"] = 2940
    r = await client.put(f"/locations/{demo_location_id}/order-scans/{scan['id']}", headers=OWNER,
                         json={"orders": [first, second]})
    assert r.status_code == 200, r.text
    assert not any("total" in w for w in r.json()["orders"][1]["warnings"])
    r = await client.post(f"/locations/{demo_location_id}/order-scans/{scan['id']}/confirm", headers=OWNER)
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["added"] == 2 and out["updated"] == 0 and out["days"] == [today.isoformat()]
    assert out["sales"] == "$117.60" and out["scan"]["status"] == "confirmed" and len(out["scan"]["order_ids"]) == 2

    # Saved like POS orders: the Clover receipt under its Clover id (a later sync updates it), lines under the
    # menu's names (so sales and recipes count them), tax and tip apart from the total.
    session.expire_all()
    clover = await session.scalar(select(Order).where(Order.provider == "clover", Order.external_id == "ABC1D2E3F4G5H"))
    assert (clover.total_cents, clover.tax_cents, clover.tip_cents, clover.status) == (8820, 420, 1200, "paid")
    assert (clover.table_name, clover.employee_name, clover.guests) == ("7", "Maya", 2)
    assert [ln.name for ln in clover.lines] == ["Spaghetti Carbonara", "Margherita Pizza", "Corkage"]
    assert clover.lines[1].category == "Pizza" and clover.lines[2].category is None
    docket = await session.scalar(select(Order).where(Order.provider == "scan", Order.location_id == demo_location_id))
    assert docket.lines[0].name == "Tiramisu" and docket.total_cents == 2940
    day = await session.get(DailySales, (demo_location_id, today))
    assert day.gross_cents == gross_before + 8820 + 2940
    sold = await session.get(ItemSalesDaily, (demo_location_id, today, "Margherita Pizza"))
    assert sold is not None and sold.qty >= 1

    # Confirming again, or editing after, isn't possible.
    again = await client.post(f"/locations/{demo_location_id}/order-scans/{scan['id']}/confirm", headers=OWNER)
    assert again.status_code == 409 and "already" in again.json()["detail"]
    assert (await client.put(f"/locations/{demo_location_id}/order-scans/{scan['id']}", headers=OWNER,
                             json={"orders": [first]})).status_code == 409


async def test_scanning_the_same_receipts_again_updates_instead_of_doubling(client, session, demo_location_id,
                                                                             fake_llm):
    loc = await session.get(Location, demo_location_id)
    day = inv.local_today(loc).isoformat()
    first = await _scan(client, demo_location_id, fake_llm, two_receipts(day))
    await client.post(f"/locations/{demo_location_id}/order-scans/{first['id']}/confirm", headers=OWNER)
    count = await session.scalar(select(func.count()).select_from(Order).where(Order.location_id == demo_location_id))
    again = await _scan(client, demo_location_id, fake_llm, two_receipts(day))
    assert again["orders"][0]["existing"] and any("Already in Pass from Clover" in w for w in again["orders"][0]["warnings"])
    assert again["orders"][1]["existing"] and any("earlier scan" in w for w in again["orders"][1]["warnings"])
    r = await client.post(f"/locations/{demo_location_id}/order-scans/{again['id']}/confirm", headers=OWNER)
    assert r.json()["added"] == 0 and r.json()["updated"] == 2
    session.expire_all()
    assert await session.scalar(select(func.count()).select_from(Order).where(
        Order.location_id == demo_location_id)) == count


async def test_confirmed_receipts_take_ingredients_out_of_stock(client, session, demo_location_id, fake_llm):
    base = f"/locations/{demo_location_id}"
    r = await client.post(f"{base}/inventory/items", headers=OWNER, json={"name": "Mascarpone", "unit": "g",
                                                                         "unit_cost": 2, "qty": 1000})
    mascarpone = r.json()["id"]
    tiramisu = await session.scalar(select(Item).where(Item.location_id == demo_location_id, Item.name == "Tiramisu"))
    r = await client.put(f"{base}/recipes/{tiramisu.id}", headers=OWNER,
                         json={"lines": [{"ingredient_id": mascarpone, "qty": 100, "unit": "g"}]})
    assert r.status_code == 200, r.text
    loc = await session.get(Location, demo_location_id)
    sold_before = await session.get(ItemSalesDaily, (demo_location_id, inv.local_today(loc), "Tiramisu"))
    qty_before = sold_before.qty if sold_before else 0
    scan = await _scan(client, demo_location_id, fake_llm, {"receipts": [
        {"receipt_number": "88", "date": inv.local_today(loc).isoformat(), "time": "13:00",
         "lines": [{"name": "Tiramisu", "qty": 3, "unit_price": 14}], "tax": 2.10, "total": 44.10}]})
    r = await client.post(f"{base}/order-scans/{scan['id']}/confirm", headers=OWNER)
    assert r.status_code == 200, r.text
    session.expire_all()
    # Every Tiramisu sold today counts: the 3 scanned and any the demo already had.
    assert (await session.get(Item, mascarpone)).stock_qty == 1000 - 100 * (qty_before + 3)


async def test_failures_retry_pdf_and_leaving_receipts_out(client, session, demo_location_id, fake_llm):
    base = f"/locations/{demo_location_id}/order-scans"
    bad = await _upload(client, demo_location_id, "notes.txt", b"hello", "text/plain")
    assert bad.status_code == 422 and "receipt" in bad.json()["detail"]
    pdf = await _upload(client, demo_location_id, "receipts.pdf", b"%PDF-1.4 fake", "application/pdf")
    fake_llm([text_result("Sorry, I can't read that.")])
    await run_pending(time_budget_s=20)
    session.expire_all()
    scan = await session.get(OrderScan, pdf.json()["id"])
    assert scan.status == "failed" and "couldn't read" in scan.error
    # Not a receipt at all.
    fake_llm([receipts_result(receipts=[], not_a_receipt=True)])
    assert (await client.post(f"{base}/{scan.id}/retry", headers=OWNER)).status_code == 200
    await run_pending(time_budget_s=20)
    out = (await client.get(f"{base}/{scan.id}", headers=OWNER)).json()
    assert out["status"] == "failed" and "doesn't look like a customer receipt" in out["error"]
    llm = fake_llm([receipts_result(**two_receipts("2026-12-20"))])
    await client.post(f"{base}/{scan.id}/retry", headers=OWNER)
    await run_pending(time_budget_s=20)
    assert llm.calls[0]["messages"][0]["content"][0]["type"] == "document"  # PDFs go to the model as documents
    out = (await client.get(f"{base}/{scan.id}", headers=OWNER)).json()
    assert out["status"] == "review" and len(out["orders"]) == 2
    assert (await client.get(f"{base}/{scan.id}/file", headers=OWNER)).content.startswith(b"%PDF")
    # Leave both out: nothing to confirm. Discard instead.
    orders = [{**o, "include": False} for o in out["orders"]]
    r = await client.put(f"{base}/{scan.id}", headers=OWNER, json={"orders": orders})
    assert r.json()["order_count"] == 0
    r = await client.post(f"{base}/{scan.id}/confirm", headers=OWNER)
    assert r.status_code == 409 and "left out" in r.json()["detail"]
    assert (await client.post(f"{base}/{scan.id}/discard", headers=OWNER)).json()["status"] == "discarded"
    assert all(s["id"] != scan.id for s in (await client.get(base, headers=OWNER)).json())


async def test_without_ai_orders_are_added_by_hand_and_bad_input_is_refused(client, session, demo_location_id):
    base = f"/locations/{demo_location_id}/order-scans"
    r = await _upload(client, demo_location_id)
    await run_pending(time_budget_s=20)
    scan = (await client.get(f"{base}/{r.json()['id']}", headers=OWNER)).json()
    assert scan["status"] == "review" and "by hand" in scan["warnings"][0]
    menu = (await client.get(f"{base}/menu", headers=OWNER)).json()
    caesar = next(m for m in menu if m["name"] == "Caesar Salad")
    assert all(m["price_cents"] > 0 for m in menu)  # dishes, not ingredients
    bad = await client.put(f"{base}/{scan['id']}", headers=OWNER, json={"orders": [
        {"day": "2026-12-27", "time": "25:00", "lines": []}]})
    assert bad.status_code == 422
    r = await client.put(f"{base}/{scan['id']}", headers=OWNER, json={"orders": [
        {"day": "2026-12-27", "time": "18:30", "status": "refunded",
         "lines": [{"name": "Caesar", "qty": 1, "unit_price_cents": 1900, "total_cents": 1900,
                    "item_id": caesar["id"]}], "total_cents": 1900}]})
    assert r.status_code == 200, r.text
    assert r.json()["orders"][0]["lines"][0]["item_id"] == caesar["id"]  # the person's choice stands
    r = await client.post(f"{base}/{scan['id']}/confirm", headers=OWNER)
    assert r.status_code == 200 and r.json()["sales"] == "$0.00"  # a refund doesn't count as sales
    session.expire_all()
    order = await session.get(Order, r.json()["scan"]["order_ids"][0])
    assert order.status == "refunded" and order.lines[0].name == "Caesar Salad"
    assert order.opened_at.astimezone(inv.ZoneInfo("America/Vancouver")).hour == 18


async def test_other_restaurants_cant_see_or_use_scans(client, demo_location_id, fake_llm):
    assert (await _upload(client, demo_location_id, headers=INTRUDER)).status_code in (403, 404)
    scan = await _scan(client, demo_location_id, fake_llm, two_receipts("2026-12-20"))
    base = f"/locations/{demo_location_id}/order-scans/{scan['id']}"
    for method, path in (("get", ""), ("get", "/file"), ("post", "/confirm"), ("post", "/discard")):
        r = await getattr(client, method)(f"{base}{path}", headers=INTRUDER)
        assert r.status_code in (403, 404), (path, r.status_code)
