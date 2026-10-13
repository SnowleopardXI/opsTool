import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi import HTTPException
from pydantic import ValidationError
from server import config_store, main
from server.models import SiteConfig, SiteLinksUpdateRequest
from tests.test_resource_config_api import make_request
from tests.factories import make_user


class SiteLinksTests(unittest.IsolatedAsyncioTestCase):
    async def test_save_isolated_and_preserves_site_fields(self):
        with tempfile.TemporaryDirectory() as directory, patch.object(config_store, "CONFIG_DIR", Path(directory)):
            config_store.save_config(SiteConfig(site="lab", tag="Demo"))
            config_store.save_config(SiteConfig(site="other"))
            payload = SiteLinksUpdateRequest(link_groups=[{"name": "监控", "links": [{"name": "Grafana", "url": "https://example.com/grafana"}]}])
            await main.update_site_links("lab", payload, make_request())
            saved = config_store.load_config("lab")
            self.assertEqual(saved.link_groups, payload.link_groups)
            self.assertEqual(saved.tag, "Demo")
            from server.api.dependencies import public_config
            self.assertEqual(public_config(saved).link_groups, payload.link_groups)
            self.assertEqual(config_store.load_config("other").link_groups, [])
            await main.update_site_links("lab", SiteLinksUpdateRequest(), make_request())
            self.assertEqual(config_store.load_config("lab").link_groups, [])

    async def test_non_dev_cannot_write(self):
        request = make_request()
        request.state.audit_user = make_user(is_dev=False, all_sites=True)
        with self.assertRaises(HTTPException) as error:
            await main.update_site_links("lab", SiteLinksUpdateRequest(), request)
        self.assertEqual(error.exception.status_code, 403)

    def test_reject_unsafe_urls_and_blank_groups(self):
        for url in ["javascript:alert(1)", "data:text/html,test", "/relative", "https://", "https://exa mple.com"]:
            with self.assertRaises(ValidationError):
                SiteLinksUpdateRequest(link_groups=[{"name": "Group", "links": [{"name": "Link", "url": url}]}])
        with self.assertRaises(ValidationError):
            SiteLinksUpdateRequest(link_groups=[{"name": " "}])
