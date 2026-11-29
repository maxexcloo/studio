"""Serve a standalone Studio upscale engine."""

import asyncio
import hmac
import os
import re
import shutil
import signal
import sys
from importlib import import_module
from pathlib import Path
from tempfile import TemporaryDirectory
from time import monotonic

CLI = Path("/opt/seedvr2/inference_cli.py")
ROUTE = "/studio/worker/upscale"
VAE = "ema_vae_fp16.safetensors"
MODEL = re.compile(r"seedvr2_ema_[37]b[-\w]+\.(safetensors|gguf)", re.IGNORECASE)
JOB_ID = re.compile(r"[0-9a-f-]{36}")
VIDEO_EXTENSIONS = {".mp4", ".webm", ".mov", ".mkv", ".m4v"}
MAX_BYTES = 512 * 1024 * 1024
ENGINES = {
    "kandinsky-image": ("upscale_kandinsky_image", False),
    "kandinsky-video": ("upscale_kandinsky_video", True),
    "flashvsr-plus": ("upscale_flashvsr", True),
}


def weights(root):
    if not (root / VAE).is_file():
        return []
    return sorted(
        file.name
        for file in root.iterdir()
        if MODEL.fullmatch(file.name) and file.is_file()
    )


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


async def restore(source, output, root, settings):
    video = source.suffix in VIDEO_EXTENSIONS
    input_media = source
    scale = settings["preScale"]
    if scale < 1:
        input_media = source.with_name("scaled" + (".mp4" if video else ".png"))
        await run_command(
            "ffmpeg",
            "-nostdin",
            "-loglevel",
            "error",
            "-i",
            str(source),
            "-an",
            "-vf",
            f"scale=trunc(iw*{scale}/2)*2:trunc(ih*{scale}/2)*2:flags=bicubic",
            *(["-c:v", "libx264", "-crf", "0"] if video else ["-frames:v", "1"]),
            str(input_media),
        )
    restored = output.with_name("silent.mp4") if video else output
    # CLI argument choices discover extra weights in ./models/SEEDVR2.
    model_root = source.parent / "models"
    model_root.mkdir()
    (model_root / "SEEDVR2").symlink_to(root, target_is_directory=True)
    await run_command(
        sys.executable,
        str(CLI),
        str(input_media),
        "--output",
        str(restored),
        "--model_dir",
        str(root),
        "--dit_model",
        settings["model"],
        "--resolution",
        str(settings["resolution"]),
        "--max_resolution",
        str(settings["maxResolution"]),
        "--color_correction",
        "wavelet",
        "--batch_size",
        "5" if video else "1",
        "--seed",
        str(settings["seed"]),
        "--blocks_to_swap",
        str(settings["blocksToSwap"]),
        "--swap_io_components",
        "--dit_offload_device",
        "cpu",
        "--vae_offload_device",
        "cpu",
        "--vae_encode_tiled",
        "--vae_encode_tile_size",
        str(settings["tileSize"]),
        "--vae_decode_tiled",
        "--vae_decode_tile_size",
        str(settings["tileSize"]),
        *(["--video_backend", "ffmpeg", "--chunk_size", "50"] if video else []),
        cwd=source.parent,
    )
    if video:
        await run_command(
            "ffmpeg",
            "-nostdin",
            "-loglevel",
            "error",
            "-i",
            str(restored),
            "-i",
            str(source),
            "-map",
            "0:v:0",
            "-map",
            "1:a:0?",
            "-c:v",
            "copy",
            "-c:a",
            "aac",
            "-movflags",
            "+faststart",
            str(output),
        )
    if not output.is_file() or not output.stat().st_size:
        raise OSError("SeedVR2 did not write a result")


def app_for(web, root, token, engine="seedvr2", runner=None):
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
            {"engine": engine, "weights": weights(root)}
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
        if engine != "seedvr2" and ENGINES[engine][1] != (
            extension in VIDEO_EXTENSIONS
        ):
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
                engine == "seedvr2" and settings["model"] not in weights(root)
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
                if runner is None:
                    await restore(source, output, root, settings)
                else:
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


def serve():
    from aiohttp import web

    engine = os.environ["STUDIO_UPSCALE_ENGINE"]
    root = Path(os.environ["STUDIO_UPSCALE_MODEL_DIR"]).resolve()
    token = os.environ["STUDIO_WORKER_TOKEN"]
    runner = None
    if engine == "seedvr2":
        installed = root.is_dir() and CLI.is_file()
    else:
        runner = import_module(f".{ENGINES[engine][0]}", __package__)
        installed = runner.installed(root)
    if not token or not installed:
        raise ValueError(
            "The upscale worker needs its model files, runner and worker token."
        )
    web.run_app(
        app_for(web, root, token, engine, runner),
        host="0.0.0.0",
        port=8188,
        access_log=None,
    )


if __name__ == "__main__":
    serve()
