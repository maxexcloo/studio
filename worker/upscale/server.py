"""Serve a standalone Studio upscale engine."""

import asyncio
import hmac
import os
import re
import shutil
import signal
from contextlib import nullcontext
from functools import partial
from importlib import import_module
from pathlib import Path
from tempfile import TemporaryDirectory
from time import monotonic

ROUTE = "/studio/worker/upscale"
JOB_ID = re.compile(r"[0-9a-f-]{36}")
VIDEO_EXTENSIONS = {".mp4", ".webm", ".mov", ".mkv", ".m4v"}
MAX_BYTES = 512 * 1024 * 1024
ENGINES = {
    "seedvr2": ("upscale_seedvr2", None),
    "kandinsky-image": ("upscale_kandinsky_image", False),
    "kandinsky-video": ("upscale_kandinsky_video", True),
    "flashvsr-plus": ("upscale_flashvsr", True),
}


async def run_command(*args, cwd=None):
    process = await asyncio.create_subprocess_exec(
        *args, cwd=cwd, stdin=asyncio.subprocess.DEVNULL, start_new_session=True
    )
    try:
        if await process.wait():
            raise OSError("Upscale command failed")
    except asyncio.CancelledError:
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        await process.wait()
        raise


def app_for(web, root, token, engine, runner, lease=nullcontext):
    routes = web.RouteTableDef()
    tasks = {}
    directory = TemporaryDirectory(prefix="studio-upscale-")
    base = Path(directory.name)
    transfer = asyncio.Lock()
    receiving = None

    def require_auth(request):
        supplied = request.headers.get("X-Studio-Worker-Token", "")
        if not token or not hmac.compare_digest(token.encode(), supplied.encode()):
            raise web.HTTPForbidden()

    def discard(key):
        task, output, _ = tasks.pop(key)
        if not task.cancelled():
            task.exception()
        shutil.rmtree(output.parent)

    @routes.get("/studio/worker")
    async def ready(_request):
        return web.json_response({"ok": True})

    @routes.get(ROUTE)
    async def inventory(request):
        require_auth(request)
        return web.json_response(
            {"engine": engine, "weights": runner.weights(root)}
            if engine == "seedvr2"
            else {"engine": engine, "ready": runner.installed(root)}
        )

    @routes.put(ROUTE + "/{id}")
    async def submit(request):
        nonlocal receiving
        require_auth(request)
        key = request.match_info["id"]
        if not JOB_ID.fullmatch(key):
            raise web.HTTPNotFound()
        if key in tasks:
            return web.Response(status=202)
        if transfer.locked() or any(not task.done() for task, _, _ in tasks.values()):
            raise web.HTTPConflict(text="The upscale worker is busy.")
        extension = request.query.get("extension")
        if extension != ".png" and extension not in VIDEO_EXTENSIONS:
            raise web.HTTPBadRequest(text="Unsupported upscale source.")
        video_only = ENGINES[engine][1]
        if video_only is not None and video_only != (extension in VIDEO_EXTENSIONS):
            raise web.HTTPBadRequest(
                text="This engine does not support the source media type."
            )
        try:
            settings = {
                field: int(request.query[field])
                for field in (
                    "resolution",
                    "maxResolution",
                    "blocksToSwap",
                    "tileSize",
                    "seed",
                )
            }
            settings.update(
                model=request.query["model"],
                preScale=float(request.query["preScale"]),
                target=int(request.query.get("target", 0)),
            )
            if (
                engine == "seedvr2" and settings["model"] not in runner.weights(root)
            ) or not 0 < settings["preScale"] <= 1:
                raise ValueError
        except (ValueError, KeyError):
            raise web.HTTPBadRequest(text="Invalid upscale settings.")
        async with transfer:
            for previous, (task, _, accepted) in list(tasks.items()):
                if task.done() and accepted < monotonic() - 7200:
                    discard(previous)
            job_dir = base / key
            job_dir.mkdir()
            source = job_dir / ("source" + extension)
            output = job_dir / ("output.png" if extension == ".png" else "output.mp4")
            receiving = key
            try:
                count = 0
                with source.open("wb") as file:
                    async for chunk in request.content.iter_chunked(256 * 1024):
                        count += len(chunk)
                        if count > MAX_BYTES:
                            raise web.HTTPRequestEntityTooLarge(
                                max_size=MAX_BYTES, actual_size=count
                            )
                        file.write(chunk)
                if not count:
                    raise web.HTTPBadRequest(text="The upscale source is empty.")
            except BaseException:
                shutil.rmtree(job_dir)
                raise
            finally:
                receiving = None

            async def upscale():
                async with lease():
                    await runner.restore(source, output, root, settings, run_command)
                if not output.is_file() or not output.stat().st_size:
                    raise OSError("The upscale engine did not write a result.")

            task = asyncio.create_task(upscale())
            tasks[key] = (task, output, monotonic())
        return web.Response(status=202)

    @routes.get(ROUTE + "/{id}")
    async def status(request):
        require_auth(request)
        key = request.match_info["id"]
        if key == receiving:
            return web.json_response({"status": "running"})
        current = tasks.get(key)
        if current is None:
            raise web.HTTPNotFound()
        task, output, _ = current
        if task.cancelled():
            return web.json_response({"status": "cancelled"})
        if not task.done():
            return web.json_response({"status": "running"})
        error = task.exception()
        if error:
            result = {"status": "failed"}
            if isinstance(error, ValueError):
                result["error"] = str(error)
            return web.json_response(result)
        if request.query.get("result"):
            return web.FileResponse(output)
        return web.json_response({"status": "done"})

    @routes.delete(ROUTE + "/{id}")
    async def stop(request):
        require_auth(request)
        key = request.match_info["id"]
        if key in tasks:
            task, _, _ = tasks[key]
            if request.query.get("discard") and task.done():
                discard(key)
            elif not task.done():
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)
        return web.Response(status=204)

    async def cleanup(_app):
        for task, _, _ in tasks.values():
            task.cancel()
        await asyncio.gather(
            *(task for task, _, _ in tasks.values()), return_exceptions=True
        )
        directory.cleanup()

    app = web.Application()
    app.add_routes(routes)
    app.on_cleanup.append(cleanup)
    return app


def runner_for(engine, root):
    runner = import_module(f".{ENGINES[engine][0]}", __package__)
    if not runner.installed(root):
        raise ValueError("The upscale worker needs its model files.")
    return runner


def serve():
    from aiohttp import web

    token = os.environ["STUDIO_WORKER_TOKEN"]
    if not token:
        raise ValueError("The upscale worker needs its worker token.")
    if "STUDIO_UPSCALE_RADIANCE_DIR" in os.environ:
        import json

        from .radiance import radiance_proxy

        app = web.Application(client_max_size=MAX_BYTES)
        radiance = radiance_proxy()
        for engine, model in json.loads(os.environ["STUDIO_UPSCALE_MODELS"]).items():
            root = Path(model["directory"]).resolve()
            lease = partial(radiance.lease, model["vramMiB"], model["ramMiB"])
            app.add_subapp(
                "/" + engine,
                app_for(web, root, token, engine, runner_for(engine, root), lease),
            )
        radiance.register(app, token)
    else:
        engine = os.environ["STUDIO_UPSCALE_ENGINE"]
        root = Path(os.environ["STUDIO_UPSCALE_MODEL_DIR"]).resolve()
        app = app_for(web, root, token, engine, runner_for(engine, root))
    web.run_app(
        app,
        host="0.0.0.0",
        port=8188,
        access_log=None,
        handler_cancellation=True,
    )


if __name__ == "__main__":
    serve()
