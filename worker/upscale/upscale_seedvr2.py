"""Run the standalone SeedVR2 image and video upscaler."""

import re
import sys
from pathlib import Path

CLI = Path("/opt/seedvr2/inference_cli.py")
VAE = "ema_vae_fp16.safetensors"
MODEL = re.compile(r"seedvr2_ema_[37]b[-\w]+\.(safetensors|gguf)", re.IGNORECASE)


def installed(root):
    return root.is_dir() and CLI.is_file()


def weights(root):
    if not (root / VAE).is_file():
        return []
    return sorted(
        file.name
        for file in root.iterdir()
        if MODEL.fullmatch(file.name) and file.is_file()
    )


async def restore(source, output, root, settings, run_command):
    video = source.suffix != ".png"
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
