"""Share a two-card Radiance pod with the standalone image upscalers."""

import asyncio
import ctypes
import hmac
import json
import logging
import os
from contextlib import asynccontextmanager
from copy import deepcopy
from dataclasses import dataclass
from email import policy
from email.parser import BytesParser
from pathlib import Path
from tempfile import NamedTemporaryFile
from time import time

import yaml
from aiohttp import ClientError, ClientSession, ClientTimeout, WSMsgType, web

LIST_ROUTES = {"/v1/models", "/models"}
MAINTENANCE_ROUTE = "/studio/worker/upscale-maintenance/{lease_id:[0-9a-f]{32}}"
MAINTENANCE_SECONDS = 15 * 60
logger = logging.getLogger(__name__)
HOP_HEADERS = {
    "connection",
    "content-length",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
}


def mapping(node):
    return {key.value: (key, value) for key, value in node.value}


def catalogues(configuration):
    # Radiance passes YAML scalars to its CLI as text, including `on` and `off`.
    loader = yaml.SafeLoader(configuration)
    try:
        catalogue = loader.get_single_node()
        sections = mapping(catalogue)
        models = sections["models"][1]
        defaults = sections.get("defaults")
        default_tp = 1
        if defaults is not None:
            options = deepcopy(defaults[1])
            loader.flatten_mapping(options)
            fields = mapping(options)
            if "tp" in fields:
                default_tp = int(fields["tp"][1].value)
        # Each model needs its own cards, even when other models inherit from it.
        full = [(name, deepcopy(model)) for name, model in models.value]
        for _, model in full:
            loader.flatten_mapping(model)
    finally:
        loader.dispose()
    single = []
    names = set()
    for name, model in full:
        fields = mapping(model)
        model.value = list(fields.values())
        tp = int(fields["tp"][1].value) if "tp" in fields else default_tp
        if tp != 1:
            continue
        model.value = [
            (key, value) for key, value in model.value if key.value != "cards"
        ]
        model.value.extend(yaml.compose("cards: [0]", Loader=yaml.SafeLoader).value)
        single.append((name, model))
        names.add(name.value)
        aliases = fields.get("aliases", (None, None))[1]
        if isinstance(aliases, yaml.SequenceNode):
            names.update(alias.value for alias in aliases.value)
        elif aliases is not None:
            names.add(aliases.value)
    models.value = full
    home = yaml.serialize(catalogue, Dumper=yaml.SafeDumper)
    models.value = single
    return home, yaml.serialize(catalogue, Dumper=yaml.SafeDumper), names


def worker_card():
    hip = ctypes.CDLL("libamdhip64.so")
    bus = ctypes.create_string_buffer(32)
    if hip.hipDeviceGetPCIBusId(bus, len(bus), 1):
        raise RuntimeError("The upscale sidecar needs Radiance's second ROCm device.")
    return Path("/sys/bus/pci/devices") / bus.value.decode()


def write_spec(path, specification):
    with NamedTemporaryFile("w", dir=path.parent, delete=False) as temporary:
        temporary.write(specification)
    Path(temporary.name).replace(path)


def request_model(route, body, content_type=""):
    if route.startswith(("/v1/models/", "/models/")):
        return route.split("/models/", 1)[1]
    if body is None:
        return None
    if content_type.startswith("multipart/form-data"):
        envelope = ("Content-Type: " + content_type + "\r\n\r\n").encode()
        parts = BytesParser(policy=policy.default).parsebytes(envelope + body)
        return next(
            (
                part.get_content().strip()
                for part in parts.iter_parts()
                if part.get_param("name", header="Content-Disposition") == "model"
            ),
            None,
        )
    try:
        value = json.loads(body)
    except (ValueError, UnicodeError):
        return None
    model = value.get("model") if isinstance(value, dict) else None
    return model if isinstance(model, str) else None


@dataclass(frozen=True)
class MaintenanceLease:
    id: str
    stop: asyncio.Event
    ready: asyncio.Future[bool]
    task: asyncio.Task[bool]


class Radiance:
    def __init__(self, upstream, directory, token, card):
        self.upstream = upstream
        self.active_file = directory / "radiance.yaml"
        self.full_file = directory / "radiance-full.yaml"
        self.card = card
        self.token = token
        self.condition = asyncio.Condition()
        self.lock = asyncio.Lock()
        self.mode = "switching"
        self.forwarded = 0
        self.full_inventory = None
        self.session = None
        self.maintenance: MaintenanceLease | None = None

    async def native(self, method, endpoint):
        async with self.session.request(
            method,
            self.upstream + endpoint,
            headers={"Authorization": f"Bearer {self.token}"},
            timeout=ClientTimeout(total=180),
        ) as response:
            response.raise_for_status()
            return await response.json()

    async def drain(self):
        async with asyncio.timeout(180):
            async with self.condition:
                await self.condition.wait_for(lambda: self.forwarded == 0)
            while True:
                live = (await self.native("GET", f"/history?since={int(time())}"))[
                    "live"
                ]
                if not any(
                    model["in_flight"] or model["waiting"] for model in live["models"]
                ):
                    return
                await asyncio.sleep(1)

    async def change(self, mode):
        async with self.condition:
            self.mode = mode
            self.condition.notify_all()

    async def reload(self, configuration):
        write_spec(self.active_file, configuration)
        await self.native("POST", "/admin/reload")

    async def startup(self, _app):
        self.session = ClientSession(
            auto_decompress=False, timeout=ClientTimeout(total=None, sock_connect=10)
        )
        async with asyncio.timeout(90):
            while True:
                try:
                    await self.native("GET", "/health")
                    break
                except (ClientError, OSError, ValueError):
                    await asyncio.sleep(1)
        self.home, self.single, self.single_models = catalogues(
            self.full_file.read_text()
        )
        await self.reload(self.home)
        await self.change("home")

    async def cleanup(self, _app):
        if self.maintenance:
            self.maintenance.stop.set()
            await self.maintenance.task
        if self.session:
            await self.session.close()

    def available_memory(self):
        mib = 1024 * 1024
        free_vram = int((self.card / "mem_info_vram_total").read_text()) - int(
            (self.card / "mem_info_vram_used").read_text()
        )
        free_ram = next(
            int(line.split()[1]) * 1024
            for line in Path("/proc/meminfo").read_text().splitlines()
            if line.startswith("MemAvailable:")
        )
        return free_vram // mib, free_ram // mib

    @asynccontextmanager
    async def lease(self, minimum_vram_mib, minimum_ram_mib):
        async with self.lock:
            await self.change("switching")
            changed = False
            try:
                await self.drain()
                self.full_inventory = await self.native("GET", "/v1/models")
                changed = True
                await self.reload(self.single)
                free_vram, free_ram = self.available_memory()
                if free_vram < minimum_vram_mib or free_ram < minimum_ram_mib:
                    raise ValueError(
                        f"This upscale needs {minimum_vram_mib} MiB free on Radiance's second GPU "
                        f"and {minimum_ram_mib} MiB of available host RAM. "
                        f"There is {free_vram} MiB of free GPU memory and {free_ram} MiB of available host RAM."
                    )
                await self.change("upscaling")
                yield
            finally:
                await self.change("switching")
                if changed:
                    await self.drain()
                    await self.reload(self.home)
                self.full_inventory = None
                await self.change("home")

    async def hold_maintenance(self, ready, stop):
        try:
            if stop.is_set():
                return True
            if self.lock.locked():
                return False
            async with self.lease(0, 0):
                if stop.is_set():
                    return True
                timer = asyncio.get_running_loop().call_later(
                    MAINTENANCE_SECONDS, stop.set
                )
                try:
                    ready.set_result(True)
                    await stop.wait()
                finally:
                    timer.cancel()
        except (ClientError, OSError, ValueError, TimeoutError) as error:
            logger.error("Radiance maintenance lease failed: %s", type(error).__name__)
            return False
        finally:
            if not ready.done():
                ready.set_result(False)
            self.maintenance = None
        return True

    def register(self, app, worker_token):
        def require_auth(request):
            token = request.headers.get("X-Studio-Worker-Token", "")
            if not worker_token or not hmac.compare_digest(
                token.encode(), worker_token.encode()
            ):
                raise web.HTTPForbidden()

        async def status(request):
            require_auth(request)
            return web.json_response(
                {"mode": self.mode, "models": sorted(self.single_models)}
            )

        async def acquire(request):
            require_auth(request)
            lease_id = request.match_info["lease_id"]
            lease = self.maintenance
            if lease is None:
                if self.lock.locked():
                    raise web.HTTPConflict(text="The upscale worker is busy.")
                stop = asyncio.Event()
                ready = asyncio.get_running_loop().create_future()
                task = asyncio.create_task(self.hold_maintenance(ready, stop))
                lease = self.maintenance = MaintenanceLease(lease_id, stop, ready, task)
            elif lease.id != lease_id or lease.stop.is_set():
                raise web.HTTPConflict(
                    text="A maintenance lease is already held or releasing."
                )
            if not await asyncio.shield(lease.ready):
                raise web.HTTPServiceUnavailable(
                    text="Could not acquire the maintenance lease."
                )
            return web.Response(status=204)

        async def release(request):
            require_auth(request)
            lease = self.maintenance
            if lease is not None:
                if lease.id != request.match_info["lease_id"]:
                    raise web.HTTPNotFound()
                lease.stop.set()
                if not await asyncio.shield(lease.task):
                    raise web.HTTPServiceUnavailable(
                        text="Could not restore Radiance placement."
                    )
            return web.Response(status=204)

        app.on_startup.append(self.startup)
        app.on_cleanup.append(self.cleanup)
        app.router.add_get("/studio/worker/upscale-placement", status)
        app.router.add_put(MAINTENANCE_ROUTE, acquire)
        app.router.add_delete(MAINTENANCE_ROUTE, release)
        app.router.add_route("*", "/{path:.*}", self.proxy)

    async def proxy(self, request):
        route = request.path
        if (
            route in LIST_ROUTES
            and request.method == "GET"
            and self.full_inventory is not None
            and hmac.compare_digest(
                request.headers.get("Authorization", "").encode(),
                f"Bearer {self.token}".encode(),
            )
        ):
            return web.json_response(self.full_inventory)
        websocket = request.headers.get("Upgrade", "").lower() == "websocket"
        demand = (
            websocket
            or request.method not in ("GET", "HEAD")
            or route.startswith(("/v1/models/", "/models/"))
        )
        content_type = request.headers.get("Content-Type", "")
        body = (
            await request.read()
            if request.content_type in ("application/json", "multipart/form-data")
            else None
        )
        model = (
            request.query.get("model")
            if websocket
            else request_model(route, body, content_type)
        )
        headers = {
            key: value
            for key, value in request.headers.items()
            if key.lower() not in HOP_HEADERS | {"host"}
            and not key.lower().startswith("sec-websocket-")
        }
        async with self.condition:
            if demand:
                await self.condition.wait_for(
                    lambda: (
                        self.mode == "home"
                        or (self.mode == "upscaling" and model in self.single_models)
                    )
                )
                self.forwarded += 1
        try:
            if websocket:
                return await self.websocket(request, headers)
            async with self.session.request(
                request.method,
                self.upstream + request.rel_url.path_qs,
                data=body
                if body is not None
                else request.content
                if request.can_read_body
                else None,
                headers=headers,
                allow_redirects=False,
            ) as upstream:
                response = web.StreamResponse(
                    status=upstream.status,
                    headers={
                        key: value
                        for key, value in upstream.headers.items()
                        if key.lower() not in HOP_HEADERS
                    },
                )
                await response.prepare(request)
                async for chunk in upstream.content.iter_chunked(65536):
                    await response.write(chunk)
                return response
        finally:
            if demand:
                async with self.condition:
                    self.forwarded -= 1
                    self.condition.notify_all()

    async def websocket(self, request, headers):
        protocols = tuple(
            value.strip()
            for value in request.headers.get("Sec-WebSocket-Protocol", "").split(",")
            if value.strip()
        )
        async with self.session.ws_connect(
            self.upstream + request.rel_url.path_qs,
            headers=headers,
            protocols=protocols,
        ) as upstream:
            downstream = web.WebSocketResponse(
                protocols=[upstream.protocol] if upstream.protocol else []
            )
            await downstream.prepare(request)

            async def forward(source, target):
                async for message in source:
                    if message.type == WSMsgType.TEXT:
                        await target.send_str(message.data)
                    elif message.type == WSMsgType.BINARY:
                        await target.send_bytes(message.data)

            tasks = [
                asyncio.create_task(forward(upstream, downstream)),
                asyncio.create_task(forward(downstream, upstream)),
            ]
            try:
                await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            finally:
                for task in tasks:
                    task.cancel()
                await asyncio.gather(*tasks, return_exceptions=True)
            return downstream


def radiance_proxy():
    card = worker_card()
    os.environ["HIP_VISIBLE_DEVICES"] = "1"
    return Radiance(
        os.environ["STUDIO_UPSCALE_RADIANCE_URL"],
        Path(os.environ["STUDIO_UPSCALE_RADIANCE_DIR"]),
        os.environ["STUDIO_RADIANCE_KEY"],
        card,
    )
