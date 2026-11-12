from __future__ import annotations

import asyncio
from datetime import datetime, timezone
import unittest
from unittest.mock import patch

from httpx import ASGITransport, AsyncClient

from server import audit, main
from tests import test_sqlite_storage


class AnnouncementTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        await test_sqlite_storage.SQLiteStorageTests.asyncSetUp(self)
        self.admin = await audit.authenticate_user("local", "admin", "test-password-123")
        _, token = await audit.create_session(self.admin)
        self.client = AsyncClient(
            transport=ASGITransport(main.app), base_url="http://test",
            headers={"Authorization": f"Bearer {token}"},
        )

    async def asyncTearDown(self):
        await self.client.aclose()
        await test_sqlite_storage.SQLiteStorageTests.asyncTearDown(self)

    async def reader(self, name="reader", *, dev=False, read_only=False):
        group = await audit.create_group(
            name=name, all_sites=False, sites=["lab"], allow_remote_access=False, read_only=read_only,
        )
        await audit.create_ad_user({"dc": "example", "sAMAccountName": name}, dev, [group["id"]])
        with patch.object(audit, "authenticate_with_ad", return_value=True):
            user = await audit.authenticate_user("example", name, "fixture-password")
        _, token = await audit.create_session(user)
        return user, {"Authorization": f"Bearer {token}"}

    async def publish(self, title="维护公告", body="# 更新\n\n**内容**"):
        response = await self.client.post("/api/announcements", json={"title": title, "body": body})
        self.assertEqual(response.status_code, 201, response.text)
        return response.json()

    async def test_ordered_unread_receipts_are_account_scoped_and_survive_restart(self):
        first = await self.publish("第一条", "    preserved Markdown indentation\n")
        second = await self.publish("第二条")
        await audit._require_pool().execute(
            "UPDATE maintain_tool_announcements SET created_at = $1",
            datetime(2026, 1, 1, tzinfo=timezone.utc),
        )
        reader, headers = await self.reader()
        _, other = await self.reader("other")
        response = await self.client.get("/api/announcements?unread_only=true", headers=headers)
        self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertEqual([item["id"] for item in response.json()], [first["id"], second["id"]])
        self.assertEqual(response.json()[0]["body"], first["body"])
        self.assertTrue(all(item["created_at"].endswith("Z") or "+00:00" in item["created_at"] for item in response.json()))
        path = f"/api/announcements/{first['id']}/read"
        receipt = await self.client.post(path, headers=headers, json={"user_id": self.admin.id})
        self.assertEqual(receipt.status_code, 200, receipt.text)
        repeated = await self.client.post(path, headers=headers)
        self.assertEqual(repeated.json(), receipt.json())
        self.assertEqual(len((await self.client.get("/api/announcements?unread_only=true", headers=other)).json()), 2)
        await audit.close()
        await audit.initialize()
        remaining = await self.client.get("/api/announcements?unread_only=true", headers=headers)
        self.assertEqual([item["id"] for item in remaining.json()], [second["id"]])
        await self.client.post(f"/api/announcements/{second['id']}/read", headers=headers)
        _, token = await audit.create_session(reader)
        response = await self.client.get("/api/announcements?unread_only=true", headers={"Authorization": f"Bearer {token}"})
        self.assertEqual(response.json(), [])
        board = (await self.client.get("/api/announcements", headers=headers)).json()
        self.assertEqual(len(board), 2)
        self.assertTrue(all(item["read_at"] for item in board))
        self.assertEqual((await self.client.get("/api/announcements?unread_only=true")).json(), [])

    async def test_admin_dev_and_readonly_permissions_are_enforced_by_api(self):
        announcement = await self.publish()
        _, regular = await self.reader()
        _, readonly = await self.reader("readonly", read_only=True)
        _, developer = await self.reader("developer", dev=True)
        payload = {"title": "New", "body": "Markdown"}
        self.assertEqual((await self.client.get("/api/announcements", headers={"Authorization": ""})).status_code, 401)
        self.assertEqual((await self.client.post("/api/announcements", json=payload, headers={"Authorization": ""})).status_code, 401)
        for headers in (regular, readonly):
            response = await self.client.post("/api/announcements", json=payload, headers=headers)
            self.assertEqual(response.status_code, 403, response.text)
            self.assertEqual((await self.client.get("/api/announcements", headers=headers)).status_code, 200)
        response = await self.client.post("/api/announcements", json=payload, headers=developer)
        self.assertEqual(response.status_code, 201, response.text)
        response = await self.client.post(f"/api/announcements/{announcement['id']}/read", headers=readonly)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual((await self.client.post("/api/announcements/999999/read", headers=regular)).status_code, 404)

    async def test_invalid_announcements_are_rejected_without_writes(self):
        for payload in (
            {"title": " ", "body": "body"},
            {"title": "title", "body": "\n \t"},
            {"title": "x" * 201, "body": "body"},
            {"title": "title", "body": "x" * 20001},
            {"title": "title"},
        ):
            with self.subTest(payload_keys=list(payload)):
                response = await self.client.post("/api/announcements", json=payload)
                self.assertEqual(response.status_code, 422, response.text)
        self.assertEqual(await audit.list_announcements(self.admin.id), [])

    async def test_concurrent_acknowledgments_keep_one_original_receipt(self):
        announcement = await self.publish()
        reader, headers = await self.reader()
        responses = await asyncio.gather(*(
            self.client.post(f"/api/announcements/{announcement['id']}/read", headers=headers)
            for _ in range(5)
        ))
        self.assertTrue(all(response.status_code == 200 for response in responses))
        self.assertEqual(len({response.json()["read_at"] for response in responses}), 1)
        self.assertEqual(await audit._require_pool().fetchval(
            "SELECT COUNT(*) FROM maintain_tool_announcement_reads WHERE user_id = $1", reader.id,
        ), 1)
