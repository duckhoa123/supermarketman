"""Prep lists: what to make tomorrow from same-weekday sales, through nested prep; sent to one person; ticked off."""

from datetime import timedelta

from sqlalchemy import select

from app.models import Alert, ItemSalesDaily, Location, OrgMember, User
from app.services import inventory as inv
from app.services.prep_lists import round_up, suggest
from tests.conftest import OWNER

STAFF = {"Authorization": "Bearer dev:prepcook@example.com"}
OWNER_ID = "dev-owner@example.com"


async def test_prep_list_from_sales_sent_and_ticked(client, session, demo_location_id):
    base = f"/locations/{demo_location_id}"
    loc = await session.get(Location, demo_location_id)
    session.add(User(id="dev-prepcook@example.com", email="prepcook@example.com", name="Linh"))
    await session.flush()
    session.add(OrgMember(org_id=loc.org_id, user_id="dev-prepcook@example.com", role="staff"))
    await session.commit()

    async def add(**kw):
        r = await client.post(f"{base}/inventory/items", headers=OWNER, json=kw)
        assert r.status_code == 200, r.text
        return r.json()["id"]

    bones = await add(name="PL bones", unit="kg", unit_cost=500, qty=50)
    stock = await add(name="PL beef stock", unit="l", batch_qty=20)  # 20 L from 5 kg of bones
    broth = await add(name="PL pho broth", unit="l", batch_qty=10)  # 10 L from 4 L of stock
    assert (await client.put(f"{base}/recipes/{stock}", headers=OWNER, json={
        "lines": [{"ingredient_id": bones, "qty": 5, "unit": "kg"}]})).status_code == 200
    assert (await client.put(f"{base}/recipes/{broth}", headers=OWNER, json={
        "lines": [{"ingredient_id": stock, "qty": 4, "unit": "l"}]})).status_code == 200
    dish = (await client.post(f"{base}/items", headers=OWNER, json={"name": "PL pho", "price_cents": 1600})).json()
    assert (await client.put(f"{base}/recipes/{dish['id']}", headers=OWNER, json={
        "lines": [{"ingredient_id": broth, "qty": 0.5, "unit": "l"}]})).status_code == 200

    # 40 bowls on each of the last 4 same weekdays as tomorrow; a busier other day doesn't count.
    tomorrow = inv.local_today(loc) + timedelta(days=1)
    for k in range(1, 5):
        session.add(ItemSalesDaily(location_id=loc.id, day=tomorrow - timedelta(days=7 * k), name="PL pho", qty=40))
    session.add(ItemSalesDaily(location_id=loc.id, day=tomorrow - timedelta(days=3), name="PL pho", qty=400))
    await session.commit()

    plan = (await client.get(f"{base}/prep-lists/plan", headers=STAFF)).json()
    assert plan["day"] == tomorrow.isoformat() and plan["basis"].startswith("Based on the last 4 ")
    use = {i["item_id"]: i["forecast"] for i in plan["items"]}
    assert use[broth] == 20  # 40 bowls × 0.5 L
    assert use[stock] == 8  # 20 L of broth is 2 batches, 4 L of stock each
    assert bones not in use  # only prep items

    team = (await client.get(f"{base}/team", headers=OWNER)).json()["team"]
    assert {"Linh", "staff"} <= {v for p in team for v in (p["name"], p["role"])}

    # The owner sends it to Linh: 15 L of broth (5 on hand), 8 L of stock.
    r = await client.post(f"{base}/prep-lists", headers=OWNER, json={
        "for_day": tomorrow.isoformat(), "assigned_to": "dev-prepcook@example.com", "note": "Start the stock first",
        "lines": [{"item_id": broth, "qty": 15, "on_hand": 5, "forecast": 20},
                  {"item_id": stock, "qty": 8, "on_hand": 0, "forecast": 8},
                  {"item_id": bones, "qty": 3}]})  # not a prep item: left off
    assert r.status_code == 200, r.text
    pl = r.json()
    assert pl["total"] == 2 and pl["assigned_to_name"] == "Linh" and pl["lines"][0]["suggested"] == 15
    sent = await session.scalar(select(Alert).where(Alert.dedupe_key == f"prep_list:{pl['id']}"))
    assert sent.user_id == "dev-prepcook@example.com" and "PL pho broth 15 L" in sent.body
    # Only Linh sees it among the restaurant's alerts.
    assert sent.id in [a["id"] for a in (await client.get(f"{base}/alerts", headers=STAFF)).json()["alerts"]]
    assert sent.id not in [a["id"] for a in (await client.get(f"{base}/alerts", headers=OWNER)).json()["alerts"]]

    assert [x["id"] for x in (await client.get(f"{base}/prep-lists", headers=STAFF)).json()["lists"]] == [pl["id"]]
    r = await client.post(f"{base}/prep-lists/{pl['id']}/tick", headers=STAFF, json={"item_id": broth})
    assert r.json()["status"] == "open" and r.json()["done"] == 1 and r.json()["lines"][0]["done_by_name"] == "Linh"
    r = await client.post(f"{base}/prep-lists/{pl['id']}/tick", headers=STAFF, json={"item_id": stock})
    assert r.json()["status"] == "done" and r.json()["completed_by_name"] == "Linh"
    done = await session.scalar(select(Alert).where(Alert.dedupe_key == f"prep_done:{pl['id']}"))
    assert done.user_id == OWNER_ID and done.title.startswith("Linh finished the prep list for ")
    # Unticking reopens it; only the sender (or a manager) can delete it.
    r = await client.post(f"{base}/prep-lists/{pl['id']}/tick", headers=STAFF, json={"item_id": stock, "done": False})
    assert r.json()["status"] == "open"
    assert (await client.delete(f"{base}/prep-lists/{pl['id']}", headers=STAFF)).status_code == 403
    assert (await client.delete(f"{base}/prep-lists/{pl['id']}", headers=OWNER)).status_code == 200



def test_rounding():
    assert round_up(2.31, "l") == 2.4 and round_up(2.0, "kg") == 2.0 and round_up(3.2, "each") == 4
    assert suggest(20, 5, "l") == 15 and suggest(4, 9, "l") == 0 and suggest(7.5, None, "portion") == 8
