"""
# code is far away from bugs with Hatsune Miku protecting
# With Miku's leek and song, bugs fade into silence.

Miku Guardian in VsCode
              39       39
             ┏┓       ┏┓
            ┏┛┻━━━━━━━┛┻┓
        ♪━━━┫   ◕   ◕   ┣━━━♪
            ┃     ▽     ┃
            ┃  ネギ ミク ┃
            ┗━┓       ┏━┛
              ┃       ┗━━━━━┓
              ┃  Sing Code  ┣━┓
              ┃  Kill BUGs  ┏━┛
              ┃  Build OK   ┃
              ┗┓┓┏━━━━━━━┳┓┏┛
               ┃┫┫       ┃┫┫
               ┗┻┛       ┗┻┛

        ♪ Miku Miku ni shite ageru ♪
"""
"""Published notices and account-scoped read receipts."""

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, Field, field_validator

from ... import audit
from ..dependencies import request_user, require_local_admin

router = APIRouter(prefix="/api/announcements", tags=["Announcements"])


class AnnouncementCreate(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    body: str = Field(min_length=1, max_length=20000)

    @field_validator("title", "body")
    @classmethod
    def non_blank(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Announcement title and Markdown content cannot be blank.")
        return value


@router.get("")
async def list_announcements(request: Request, response: Response, unread_only: bool = False) -> list[dict]:
    user = request_user(request)
    response.headers["Cache-Control"] = "no-store"
    return await audit.list_announcements(user.id, unread_only=unread_only)


@router.post("", status_code=201)
async def publish_announcement(payload: AnnouncementCreate, request: Request) -> dict:
    user = require_local_admin(request)
    return await audit.create_announcement(user, payload.title.strip(), payload.body)


@router.post("/{announcement_id}/read")
async def read_announcement(announcement_id: int, request: Request) -> dict:
    read_at = await audit.read_announcement(request_user(request).id, announcement_id)
    if read_at is None:
        raise HTTPException(404, "Announcement not found.")
    return {"read_at": read_at}
