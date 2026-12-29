"""Chat with the agent. Replies stream as Server-Sent Events so text appears as it's written."""

import json

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import Response, StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agent.llm import LLMNotConfigured, get_llm
from app.agent.runner import run_chat
from app.auth import AuthUser, current_user
from app.config import get_settings
from app.db import get_session, sessionmaker
from app.models import ChatPhoto, Conversation, Location, Message
from app.services.receiving import ReceivingError, check_file
from app.tenancy import require_location

router = APIRouter(prefix="/locations/{location_id}", tags=["chat"])


class ChatIn(BaseModel):
    message: str = Field(default="", max_length=4000)
    photo_ids: list[str] = Field(default_factory=list, max_length=5)  # from POST /chat/photos
    conversation_id: str | None = None
    deep: bool = False  # "Deep analysis" toggle: use the stronger model


def _sse(event: dict) -> str:
    return f"data: {json.dumps(event, default=str)}\n\n"


@router.post("/chat/photos")
async def upload_photo(file: UploadFile = File(...), location: Location = Depends(require_location),
                       user: AuthUser = Depends(current_user), session: AsyncSession = Depends(get_session)):
    """Attach a photo or PDF (an invoice, a receipt, a menu…) to the next chat message."""
    data = await file.read(int(get_settings().invoice_max_mb * 1024 * 1024) + 1)
    try:
        kind = check_file(file.content_type, data, what="document")
    except ReceivingError as exc:
        raise HTTPException(422, str(exc)) from exc
    photo = ChatPhoto(location_id=location.id, user_id=user.id, file_name=(file.filename or "photo")[:300],
                      content_type=kind, file_bytes=data)
    session.add(photo)
    await session.commit()
    return {"id": photo.id, "content_type": kind, "name": photo.file_name}


@router.get("/chat/photos/{photo_id}")
async def photo_file(photo_id: str, location: Location = Depends(require_location),
                     user: AuthUser = Depends(current_user), session: AsyncSession = Depends(get_session)):
    row = (await session.execute(select(ChatPhoto.content_type, ChatPhoto.file_bytes).where(
        ChatPhoto.id == photo_id, ChatPhoto.location_id == location.id, ChatPhoto.user_id == user.id))).first()
    if row is None:
        raise HTTPException(404, "Photo not found")
    return Response(row[1], media_type=row[0], headers={"Cache-Control": "private, max-age=86400"})


@router.post("/chat")
async def chat(body: ChatIn, location: Location = Depends(require_location), user: AuthUser = Depends(current_user),
               session: AsyncSession = Depends(get_session)):
    text = body.message.strip()
    if not text and not body.photo_ids:
        raise HTTPException(422, "Write a message or attach a photo")
    found = {p.id: p for p in await session.scalars(select(ChatPhoto).where(
        ChatPhoto.id.in_(body.photo_ids), ChatPhoto.location_id == location.id, ChatPhoto.user_id == user.id))}
    photos = [found[i] for i in dict.fromkeys(body.photo_ids) if i in found]
    if len(photos) != len(set(body.photo_ids)):
        raise HTTPException(404, "A photo wasn't found. Attach it again.")
    if body.conversation_id:
        conv = await session.get(Conversation, body.conversation_id)
        if conv is None or conv.location_id != location.id or conv.user_id != user.id:
            raise HTTPException(404, "Conversation not found")
    else:
        conv = Conversation(location_id=location.id, user_id=user.id, agent="restaurant_manager", channel="app")
        session.add(conv)
        await session.commit()
    try:
        llm = get_llm()
    except LLMNotConfigured as exc:
        raise HTTPException(503, "The AI assistant isn't configured yet (ANTHROPIC_API_KEY missing)") from exc

    location_id, conversation_id = location.id, conv.id

    async def events():
        # The stream outlives the request's dependency session, so it opens its own.
        async with sessionmaker()() as s:
            loc = await s.get(Location, location_id)
            c = await s.get(Conversation, conversation_id)
            async for event in run_chat(s, llm, location=loc, user_id=user.id, conversation=c,
                                        text=text, deep=body.deep, photos=photos):
                yield _sse(event)

    return StreamingResponse(events(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@router.get("/conversations")
async def list_conversations(location: Location = Depends(require_location), user: AuthUser = Depends(current_user),
                             session: AsyncSession = Depends(get_session)):
    rows = await session.scalars(
        select(Conversation)
        .where(Conversation.location_id == location.id, Conversation.user_id == user.id)
        .order_by(Conversation.updated_at.desc())
        .limit(30)
    )
    return [{"id": c.id, "title": c.title, "updated_at": c.updated_at.isoformat()} for c in rows]


@router.get("/conversations/{conversation_id}")
async def get_conversation(conversation_id: str, location: Location = Depends(require_location),
                           user: AuthUser = Depends(current_user), session: AsyncSession = Depends(get_session)):
    conv = await session.get(Conversation, conversation_id)
    if conv is None or conv.location_id != location.id or conv.user_id != user.id:
        raise HTTPException(404, "Conversation not found")
    msgs = await session.scalars(
        select(Message).where(Message.conversation_id == conv.id).order_by(Message.created_at)
    )
    return {
        "id": conv.id,
        "title": conv.title,
        "messages": [
            {"role": m.role, "text": "".join(b.get("text", "") for b in m.content if b.get("type") == "text"),
             "photos": [{"id": b["id"], "content_type": b.get("content_type"), "name": b.get("name")}
                        for b in m.content if b.get("type") == "photo"],
             "created_at": m.created_at.isoformat()}
            for m in msgs
        ],
    }
