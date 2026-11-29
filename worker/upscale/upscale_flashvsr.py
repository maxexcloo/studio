"""Restore video with the official FlashVSR+ Turbo runner."""

import json
import os
import shutil
from fractions import Fraction
from pathlib import Path

FFMPEG = ("ffmpeg", "-nostdin", "-loglevel", "error")
GRID = 128


def _checkout():
    configured = os.environ.get("STUDIO_FLASHVSR_ROOT")
    return Path(configured).resolve() if configured else None


def _python(checkout):
    return checkout / ".venv/bin/python"


def installed(model):
    checkout = _checkout()
    return bool(
        checkout
        and shutil.which("ffprobe")
        and os.access(_python(checkout), os.X_OK)
        and all(
            file.is_file()
            for file in (
                _python(checkout),
                checkout / "inference/run_stream.py",
                checkout / "prompt_tensor/posi_prompt.pth",
                checkout / "ckpts/TCDecoder.ckpt",
                model / "dit.safetensors",
                model / "lq_proj_in.safetensors",
            )
        )
    )


async def _video_info(file, report, run_command, *, count=False):
    try:
        await run_command(
            "ffprobe",
            "-v",
            "error",
            "-select_streams",
            "v:0",
            *(("-count_frames",) if count else ()),
            "-show_entries",
            "stream=width,height,nb_frames,nb_read_frames,sample_aspect_ratio:stream_side_data=rotation",
            "-of",
            "json",
            "-o",
            str(report),
            str(file),
        )
        (stream,) = json.loads(report.read_text())["streams"]
        if stream["width"] > 0 and stream["height"] > 0:
            return stream
    except (OSError, ValueError, KeyError):
        pass
    raise ValueError("FlashVSR+ requires a video with a readable picture track.")


def _framing(video, settings):
    try:
        sample_aspect = Fraction(video["sample_aspect_ratio"].replace(":", "/"))
    except (KeyError, ValueError, ZeroDivisionError):
        sample_aspect = Fraction(1)
    sample_aspect = sample_aspect if sample_aspect > 0 else Fraction(1)
    width = video["width"] * sample_aspect
    height = video["height"]
    rotation = next(
        (
            float(data["rotation"])
            for data in video.get("side_data_list", [])
            if "rotation" in data
        ),
        0,
    )
    if round(rotation / 90) % 2:
        width, height = height, width

    short, long = sorted((width, height))
    target = settings["target"]
    scale = (
        target / long
        if target
        else min(settings["resolution"] / short, settings["maxResolution"] / long)
    )
    width, height = (max(2, round(side * scale / 2) * 2) for side in (width, height))
    padded_width, padded_height = (
        (side + GRID - 1) // GRID * GRID for side in (width, height)
    )
    left = (padded_width - width) // 4 * 2
    top = (padded_height - height) // 4 * 2
    return width, height, padded_width, padded_height, left, top


async def restore(source, output, model, settings, run_command):
    if output.suffix != ".mp4":
        raise ValueError("FlashVSR+ is video only.")
    if not installed(model):
        raise ValueError(
            "FlashVSR+ needs ffprobe, STUDIO_FLASHVSR_ROOT and its Turbo checkpoint files."
        )
    checkout = _checkout()
    report = output.with_name("flashvsr-probe.json")
    input_info = await _video_info(source, report, run_command)
    width, height, padded_width, padded_height, left, top = _framing(
        input_info, settings
    )
    prepared = output.with_name("flashvsr-input.mp4")
    restored = output.with_name("flashvsr-restored.mp4")
    filter_chain = []
    pre_scale = settings["preScale"]
    if pre_scale < 1:
        filter_chain.append(
            rf"scale=max(2\,trunc(iw*{pre_scale}/2)*2):max(2\,trunc(ih*{pre_scale}/2)*2):flags=bicubic"
        )
    filter_chain.extend(
        (
            f"scale={width}:{height}:flags=bicubic",
            "setsar=1",
            f"pad={padded_width}:{padded_height}:{left}:{top}",
        )
    )
    if width != padded_width or height != padded_height:
        right = padded_width - width - left
        bottom = padded_height - height - top
        filter_chain.append(
            f"fillborders=left={left}:right={right}:top={top}:bottom={bottom}:mode=smear"
        )

    # The CLI centre-crops to its requested grid. Supply that grid ourselves,
    # then remove the temporary padding after restoration.
    await run_command(
        *FFMPEG,
        "-i",
        str(source),
        "-map",
        "0:v:0",
        "-vf",
        ",".join(filter_chain),
        "-fps_mode",
        "passthrough",
        "-pix_fmt",
        "yuv420p",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "0",
        str(prepared),
    )
    await run_command(
        str(_python(checkout)),
        "-m",
        "inference.run_stream",
        "--input",
        str(prepared),
        "--output",
        str(restored),
        "--ckpt-dir",
        str(model),
        "--width",
        str(padded_width),
        "--height",
        str(padded_height),
        "--mode",
        "turbo",
        "--hardware-profile",
        "generic",
        "--attn-kernel",
        "sdpa",
        "--decode-every",
        "16",
        "--serial-tiny-decoder",
        "--seed",
        str(settings["seed"]),
        cwd=checkout,
    )

    original_frames = input_info.get("nb_frames")
    if not original_frames or original_frames == "N/A":
        original_frames = (
            await _video_info(source, report, run_command, count=True)
        ).get("nb_read_frames")
    output_info = await _video_info(restored, report, run_command)
    if (
        original_frames in (None, "N/A")
        or output_info.get("nb_frames") != original_frames
    ):
        raise ValueError("FlashVSR+ changed the video frame count.")
    if (output_info["width"], output_info["height"]) != (padded_width, padded_height):
        raise ValueError("FlashVSR+ returned an unexpected video size.")

    await run_command(
        *FFMPEG,
        "-i",
        str(restored),
        "-i",
        str(source),
        "-map",
        "0:v:0",
        "-map",
        "1:a:0?",
        "-vf",
        f"crop={width}:{height}:{left}:{top},setsar=1",
        "-fps_mode",
        "passthrough",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-crf",
        "16",
        "-c:a",
        "aac",
        "-movflags",
        "+faststart",
        str(output),
    )
