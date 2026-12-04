import asyncio
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import yaml
from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer
from upscale.radiance import Radiance


class RadiancePlacementTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        (self.root / "radiance-full.yaml").write_text(
            "models:\n  single: &base\n    tp: 1\n    aliases: [chat/single]\n"
            "    control-vector: off\n  dual:\n    <<: *base\n    tp: 2\n"
            "    aliases: [chat/dual]\n    control-vector: on\n"
        )
        self.reloads = []
        self.requests = []

        async def native(request):
            route = request.path
            if route == "/admin/reload":
                config = yaml.safe_load((self.root / "radiance.yaml").read_text())
                self.reloads.append(config["models"])
            if route == "/history":
                return web.json_response({"live": {"models": []}})
            if route == "/v1/chat/completions":
                model = (await request.json())["model"]
                self.requests.append(model)
                return web.json_response({"model": model})
            if route == "/v1/models":
                if request.headers.get("Authorization") != "Bearer radiance-token":
                    raise web.HTTPUnauthorized()
                return web.json_response(
                    {"data": [{"id": name} for name in self.reloads[-1]]}
                )
            return web.json_response({"ok": True})

        app = web.Application()
        app.router.add_route("*", "/{path:.*}", native)
        upstream = TestServer(app)
        await upstream.start_server()
        self.addAsyncCleanup(upstream.close)
        self.radiance = Radiance(
            str(upstream.make_url("")).rstrip("/"),
            self.root,
            "radiance-token",
            self.root,
        )
        proxy = web.Application()
        self.radiance.register(proxy, "worker-token")
        self.client = TestClient(TestServer(proxy))
        await self.client.start_server()
        self.addAsyncCleanup(self.client.close)

    async def test_dual_requests_wait_while_one_card_serves_the_upscale(self):
        self.assertEqual(self.reloads[0]["single"]["cards"], [0])
        self.assertNotIn("cards", self.reloads[0]["dual"])
        self.assertIn("control-vector: on", (self.root / "radiance.yaml").read_text())

        async def chat(model):
            response = await self.client.post(
                "/v1/chat/completions", json={"model": model}
            )
            return await response.json()

        with patch.object(self.radiance, "available_memory", return_value=(20, 16)):
            async with self.radiance.lease(20, 16):
                self.assertEqual(list(self.reloads[-1]), ["single"])
                self.assertIn(
                    "control-vector: off", (self.root / "radiance.yaml").read_text()
                )
                dual = asyncio.create_task(chat("dual"))
                self.assertEqual(await chat("chat/single"), {"model": "chat/single"})
                self.assertEqual(self.requests, ["chat/single"])
                status = await self.client.get(
                    "/studio/worker/upscale-placement",
                    headers={"X-Studio-Worker-Token": "worker-token"},
                )
                self.assertEqual((await status.json())["mode"], "upscaling")
                public = await self.client.get("/v1/models")
                self.assertEqual(public.status, 401)
                inventory = await self.client.get(
                    "/v1/models", headers={"Authorization": "Bearer radiance-token"}
                )
                self.assertEqual(
                    await inventory.json(), {"data": [{"id": "single"}, {"id": "dual"}]}
                )
            self.assertEqual(await asyncio.wait_for(dual, 5), {"model": "dual"})

        self.assertEqual(list(self.reloads[-1]), ["single", "dual"])

    async def test_failed_headroom_check_restores_the_dual_catalogue(self):
        for memory in [(26, 24), (27, 23)]:
            with (
                self.subTest(memory=memory),
                patch.object(self.radiance, "available_memory", return_value=memory),
            ):
                with self.assertRaisesRegex(ValueError, "needs 27 MiB free"):
                    async with self.radiance.lease(27, 24):
                        self.fail("The worker could start without memory.")
                self.assertEqual(self.radiance.mode, "home")
                self.assertEqual(list(self.reloads[-1]), ["single", "dual"])
                async with self.radiance.lease(20, 16):
                    self.assertEqual(list(self.reloads[-1]), ["single"])

    async def test_maintenance_is_authenticated_and_releases_the_shared_lease(self):
        route = "/studio/worker/upscale-maintenance/"
        path, other = route + "a" * 32, route + "b" * 32
        headers = {"X-Studio-Worker-Token": "worker-token"}
        self.assertEqual((await self.client.put(path)).status, 403)
        with patch.object(self.radiance, "available_memory", return_value=(20, 16)):
            self.assertEqual((await self.client.put(path, headers=headers)).status, 204)
            self.assertEqual((await self.client.put(path, headers=headers)).status, 204)
            self.assertEqual(self.radiance.mode, "upscaling")
            self.assertEqual(len(self.reloads), 2)
            self.assertEqual(list(self.reloads[-1]), ["single"])
            self.assertEqual(self.reloads[-1]["single"]["cards"], [0])
            self.assertTrue(self.radiance.lock.locked())
            self.assertEqual(
                (await self.client.put(other, headers=headers)).status, 409
            )
            self.assertEqual(
                (await self.client.delete(other, headers=headers)).status, 404
            )
            self.assertEqual((await self.client.delete(path)).status, 403)
            self.assertEqual(
                (await self.client.delete(path, headers=headers)).status, 204
            )
        self.assertEqual(self.radiance.mode, "home")
        self.assertEqual(list(self.reloads[-1]), ["single", "dual"])
        self.assertFalse(self.radiance.lock.locked())

    async def test_maintenance_expiry_restores_the_original_catalogue(self):
        path = "/studio/worker/upscale-maintenance/" + "a" * 32
        headers = {"X-Studio-Worker-Token": "worker-token"}
        with (
            patch.object(self.radiance, "available_memory", return_value=(20, 16)),
            patch("upscale.radiance.MAINTENANCE_SECONDS", 0),
        ):
            self.assertEqual((await self.client.put(path, headers=headers)).status, 204)
            lease = self.radiance.maintenance
            if lease:
                self.assertTrue(await asyncio.wait_for(lease.task, 5))
        self.assertIsNone(self.radiance.maintenance)
        self.assertEqual(self.radiance.mode, "home")
        self.assertEqual(
            [list(reload) for reload in self.reloads],
            [["single", "dual"], ["single"], ["single", "dual"]],
        )


if __name__ == "__main__":
    unittest.main()
