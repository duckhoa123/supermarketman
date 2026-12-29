"""The Restaurant Manager prepares things in chat (nothing changes until the card's button is pressed), and reads
photographed invoices and receipts."""

from sqlalchemy import func, select

from app.models import Booking, ChatPhoto, InvoiceScan, Item, Location, OrderScan, OrgMember, StockMovement, User
from tests.conftest import OWNER, parse_sse, text_result, tool_result
from tests.test_receiving import PNG

STAFF = {"Authorization": "Bearer dev:actioncook@example.com"}


async def ask(client, loc, fake_llm, tool, args, headers=OWNER, **body):
    llm = fake_llm([tool_result(tool, args), text_result("Ready for you.")])
    r = await client.post(f"/locations/{loc}/chat", headers=headers, json={"message": "please", **body})
    assert r.status_code == 200, r.text
    cards = [e["proposal"] for e in parse_sse(r.text) if e["type"] == "action"]
    return cards, llm.calls[-1]["messages"][-1]["content"][0]


async def test_menu_items_are_prepared_then_added_by_the_card(client, session, demo_location_id, fake_llm):
    loc = demo_location_id
    known = (await session.scalars(select(Item).where(Item.location_id == loc, Item.price_cents > 0))).first()
    cards, _ = await ask(client, loc, fake_llm, "propose_menu_items", {"items": [
        {"name": "Lemongrass Chicken", "price": 18, "category": "Noodles"}, {"name": known.name, "price": 1}]})
    assert cards[0]["kind"] == "menu_items" and [i["name"] for i in cards[0]["menu_items"]] == ["Lemongrass Chicken"]
    assert cards[0]["menu_items"][0]["price_cents"] == 1800
    assert await session.scalar(select(Item.id).where(Item.name == "Lemongrass Chicken")) is None  # only prepared

    cards, _ = await ask(client, loc, fake_llm, "propose_menu_item_change", {"item_name": known.name, "new_price": 21.5})
    assert cards[0]["item_id"] == known.id and cards[0]["changes"] == {"price_cents": 2150}
    r = await client.put(f"/locations/{loc}/items/{known.id}/details", headers=OWNER, json=cards[0]["changes"])
    assert r.status_code == 200
    _, result = await ask(client, loc, fake_llm, "propose_menu_item_change", {"item_name": "No such dish", "new_price": 2})
    assert result["is_error"]


async def test_inventory_waste_booking_and_prep_cards_match_their_endpoints(client, session, demo_location_id, fake_llm):
    loc = demo_location_id
    base = f"/locations/{loc}"
    cards, _ = await ask(client, loc, fake_llm, "propose_inventory_item", {
        "name": "Chat salmon", "unit": "kg", "quantity": 10, "cost_per_unit": 24.5})
    r = await client.post(f"{base}/inventory/items", headers=OWNER, json=cards[0]["stock_item"])
    assert r.status_code == 200, r.text
    salmon = r.json()["id"]

    cards, _ = await ask(client, loc, fake_llm, "propose_waste", {
        "item_name": "chat salmon", "quantity": 500, "unit": "g", "reason": "spoiled"})
    assert "Stock: 10 → 9.5 kg" in cards[0]["details"]
    for _ in range(2):  # pressed twice: logged once
        assert (await client.post(f"{base}/waste", headers=OWNER, json=cards[0]["waste"])).status_code == 200
    session.expire_all()
    assert (await session.get(Item, salmon)).stock_qty == 9.5
    cards, result = await ask(client, loc, fake_llm, "propose_waste", {
        "item_name": "chat salmon", "quantity": 2, "unit": "l", "reason": "spoiled"})
    assert not cards and result["is_error"]

    cards, _ = await ask(client, loc, fake_llm, "propose_table_booking", {
        "name": "Mai", "party_size": 4, "day": "tomorrow", "time": "19:00", "phone": "604 555 0101"})
    assert cards[0]["kind"] == "table_booking" and "7:00 PM" in cards[0]["details"][0]
    r = await client.post(f"{base}/bookings", headers=OWNER, json=cards[0]["table_booking"])
    assert r.status_code == 200, r.text
    assert await session.scalar(select(func.count(Booking.id)).where(Booking.name == "Mai")) == 1
    cards, result = await ask(client, loc, fake_llm, "propose_table_booking", {
        "name": "Mai", "party_size": 4, "day": "2020-01-01", "time": "19:00"})
    assert not cards and result["is_error"]

    for name in ("Chat broth", "Chat sauce"):
        assert (await client.post(f"{base}/inventory/items", headers=OWNER, json={
            "name": name, "unit": "l", "batch_qty": 10})).status_code == 200
    cards, _ = await ask(client, loc, fake_llm, "propose_prep_list", {
        "amounts": [{"name": "Chat broth", "quantity": 12}], "assign_to": "owner"})
    assert [(x["name"], x["qty"], x["unit"]) for x in cards[0]["lines"]] == [("Chat broth", 12, "L")]
    r = await client.post(f"{base}/prep-lists", headers=OWNER, json=cards[0]["prep_list"])
    assert r.status_code == 200 and r.json()["total"] == 1 and r.json()["assigned_to"] == "dev-owner@example.com"


async def test_staff_cannot_prepare_menu_changes(client, session, demo_location_id, fake_llm):
    org = (await session.get(Location, demo_location_id)).org_id
    session.add(User(id="dev-actioncook@example.com", email="actioncook@example.com"))
    await session.flush()
    session.add(OrgMember(org_id=org, user_id="dev-actioncook@example.com", role="staff"))
    await session.commit()
    cards, result = await ask(client, demo_location_id, fake_llm, "propose_menu_items",
                              {"items": [{"name": "Free lunch", "price": 0}]}, headers=STAFF)
    assert not cards and result["is_error"] and "owner or manager" in result["content"]


async def _attach(client, loc, headers=OWNER):
    r = await client.post(f"/locations/{loc}/chat/photos", headers=headers, files={"file": ("bill.png", PNG, "image/png")})
    assert r.status_code == 200, r.text
    return r.json()["id"]


async def test_invoice_photo_is_read_once_and_waits_for_approval(client, session, demo_location_id, fake_llm):
    loc = demo_location_id
    base = f"/locations/{loc}"
    photo = await _attach(client, loc)
    invoice = {"supplier_name": "Chat Produce Co", "invoice_number": "CP-1", "invoice_date": None, "subtotal": 40.0,
               "tax": 0, "total": 40.0, "lines": [{"description": "LIMES CASE", "name": "Limes", "qty": 2, "unit": "case",
                                                  "unit_price": 20.0, "line_total": 40.0, "kind": "item"}]}
    args = {"photo_id": photo, "as": "supplier_invoice"}
    llm = fake_llm([tool_result("read_photo", args), tool_result("record_invoice", invoice), text_result("Check it.")])
    r = await client.post(f"{base}/chat", headers=OWNER, json={"photo_ids": [photo]})
    events = parse_sse(r.text)
    card = next(e["proposal"] for e in events if e["type"] == "action")
    assert card["kind"] == "invoice_scan" and not card["ready"] and card["lines"][0]["name"] == "Limes"
    # The agent saw the photo itself, with its id.
    sent = llm.calls[0]["messages"][-1]["content"]
    assert sent[0]["type"] == "image" and photo in sent[-1]["text"]
    scan = await session.get(InvoiceScan, card["scan_id"])
    assert scan.status == "review"
    assert await session.scalar(select(func.count(StockMovement.id)).where(
        StockMovement.source == f"invoice:{scan.id}")) == 0  # nothing in stock yet

    # Asking again in the same chat finds the same scan, without paying to read it twice; the photo is by id now.
    conv = events[0]["conversation_id"]
    cards, _ = await ask(client, loc, fake_llm, "read_photo", args, conversation_id=conv)
    assert cards[0]["scan_id"] == scan.id
    assert (await client.post(f"{base}/invoices/{scan.id}/confirm", headers=OWNER, json={})).status_code == 200
    cards, result = await ask(client, loc, fake_llm, "read_photo", args, conversation_id=conv)
    assert not cards and "already_saved" in result["content"]

    msgs = (await client.get(f"{base}/conversations/{conv}", headers=OWNER)).json()["messages"]
    assert msgs[0]["photos"][0]["id"] == photo
    r = await client.get(f"{base}/chat/photos/{photo}", headers=OWNER)
    assert r.status_code == 200 and r.content == PNG


async def test_receipt_photo_and_wrong_guess(client, session, demo_location_id, fake_llm):
    loc = demo_location_id
    base = f"/locations/{loc}"
    photo = await _attach(client, loc)
    # Read as an invoice first (it fails), then as what it is.
    fake_llm([tool_result("read_photo", {"photo_id": photo, "as": "supplier_invoice"}), text_result("no json here"),
              tool_result("read_photo", {"photo_id": photo, "as": "customer_receipt"}),
              tool_result("record_receipts", {"receipts": [{"date": "2026-01-05", "time": "12:30", "total": 21.0,
                          "tax": 1.0, "lines": [{"name": "Mystery soup", "qty": 1, "unit_price": 20.0, "total": 20.0}]}]}),
              text_result("Saved for you to check.")])
    r = await client.post(f"{base}/chat", headers=OWNER, json={"message": "add this", "photo_ids": [photo]})
    cards = [e["proposal"] for e in parse_sse(r.text) if e["type"] == "action"]
    assert [c["kind"] for c in cards] == ["receipt_scan"], r.text
    assert (await session.get(OrderScan, cards[0]["scan_id"])).status == "review"
    first_try = await session.scalars(select(InvoiceScan.status).where(InvoiceScan.file_name == "bill.png"))
    assert first_try.all() == ["discarded"]


async def test_photos_are_private_and_checked(client, session, demo_location_id):
    base = f"/locations/{demo_location_id}"
    r = await client.post(f"{base}/chat/photos", headers=OWNER, files={"file": ("a.txt", b"hello", "text/plain")})
    assert r.status_code == 422
    assert (await client.post(f"{base}/chat", headers=OWNER, json={"message": " "})).status_code == 422
    photo = await _attach(client, demo_location_id)
    org = (await session.get(Location, demo_location_id)).org_id
    session.add(User(id="dev-actioncook@example.com", email="actioncook@example.com"))
    await session.flush()
    session.add(OrgMember(org_id=org, user_id="dev-actioncook@example.com", role="staff"))
    await session.commit()
    assert (await client.get(f"{base}/chat/photos/{photo}", headers=STAFF)).status_code == 404
    r = await client.post(f"{base}/chat", headers=STAFF, json={"message": "hi", "photo_ids": [photo]})
    assert r.status_code == 404
    assert await session.scalar(select(func.count(ChatPhoto.id))) == 1
