"""Restore videos with the Kandinsky 6.0 Video SR 2.0 Diffusers pipeline."""

import json
import os
import sys
from pathlib import Path

FPS = 24
MAX_FRAMES = 361
PYTHON_SETTING = "STUDIO_KANDINSKY_VIDEO_PYTHON"
MODEL_FILES = (
    "latent_upscaler/config.json",
    "latent_upscaler/diffusion_pytorch_model.safetensors",
    "model_index.json",
    "scheduler/scheduler_config.json",
    "transformer/config.json",
    "transformer/diffusion_pytorch_model.safetensors",
    "vae/config.json",
    "vae/diffusion_pytorch_model.safetensors",
)


def installed(model):
    interpreter = Path(os.environ.get(PYTHON_SETTING, ""))
    return (
        bool(model)
        and interpreter.is_file()
        and os.access(interpreter, os.X_OK)
        and all((Path(model) / name).is_file() for name in MODEL_FILES)
    )


def _output_size(width, height, settings):
    short_edge, long_edge = sorted((width, height))
    ratio = min(
        settings["resolution"] / short_edge, settings["maxResolution"] / long_edge
    )
    if settings["target"]:
        ratio = settings["target"] / long_edge
    return tuple(max(2, round(side * ratio / 2) * 2) for side in (width, height))


async def restore(source, output, model, settings, run_command):
    if not installed(model):
        raise ValueError(
            "Kandinsky Video SR needs its configured Python and local model bundle."
        )
    prepared = source.with_name("kandinsky-input.mp4")
    probe = source.with_name("kandinsky-probe.json")
    restored = source.with_name("kandinsky-restored.mp4")
    pre_scale = settings["preScale"]
    dimensions = (
        f"max(2\\,trunc(iw*{pre_scale}/2)*2):"
        f"max(2\\,trunc(ih*{pre_scale}/2)*2):flags=bicubic"
    )
    ffmpeg = ("ffmpeg", "-nostdin", "-loglevel", "error")
    await run_command(
        *ffmpeg,
        "-i",
        str(source),
        "-map",
        "0:v:0",
        "-vf",
        f"fps={FPS},scale={dimensions}",
        "-frames:v",
        str(MAX_FRAMES + 1),
        "-c:v",
        "libx264",
        "-crf",
        "0",
        str(prepared),
    )
    await run_command(
        "ffprobe",
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=width,height,nb_frames",
        "-of",
        "json",
        "-o",
        str(probe),
        str(prepared),
    )
    streams = json.loads(probe.read_text())["streams"]
    if not streams:
        raise ValueError("Kandinsky Video SR needs a video with readable frames.")
    video = streams[0]
    frames = int(video["nb_frames"])
    if frames > MAX_FRAMES:
        raise ValueError("Kandinsky Video SR supports clips up to 15 seconds.")
    width, height = video["width"], video["height"]
    target_width, target_height = _output_size(width, height, settings)
    ratio = max(target_width / width, target_height / height)
    scale = 2 if ratio <= 2 else 2.25 if ratio <= 2.25 else 4
    await run_command(
        os.environ[PYTHON_SETTING],
        str(Path(__file__).resolve()),
        str(prepared),
        str(restored),
        str(Path(model).resolve()),
        str(scale),
        str(settings["seed"]),
    )
    await run_command(
        *ffmpeg,
        "-i",
        str(restored),
        "-i",
        str(source),
        "-map",
        "0:v:0",
        "-map",
        "1:a:0?",
        "-vf",
        f"scale={target_width}:{target_height}:flags=lanczos,setsar=1",
        "-c:v",
        "libx264",
        "-crf",
        "15",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-t",
        str(frames / FPS),
        "-movflags",
        "+faststart",
        str(output),
    )


def _render(source, output, model, scale, seed):
    import torch
    from diffusers import Kandinsky6SRPipeline
    from diffusers.utils import export_to_video, load_video

    frames = load_video(source)
    count = len(frames)
    if not 0 < count <= MAX_FRAMES:
        raise ValueError("Kandinsky Video SR supports clips up to 15 seconds.")
    # The temporal stride requires 1 + 8k frames. Pad the tail and trim it after inference.
    padded = 1 + 8 * max(1, (count + 6) // 8)
    frames.extend([frames[-1]] * (padded - count))
    torch._inductor.config.max_autotune = True
    pipeline = Kandinsky6SRPipeline.from_pretrained(
        model, dtype=torch.bfloat16, local_files_only=True
    )
    pipeline.enable_model_cpu_offload()
    pipeline.transformer.set_attention_backend("flex")
    pipeline.transformer.compile_repeated_blocks(fullgraph=True)
    result = pipeline(
        video=frames,
        resolution_scale=float(scale),
        num_inference_steps=2,
        generator=torch.Generator("cuda").manual_seed(int(seed)),
    )
    export_to_video(
        result.frames[0][:count], output, fps=FPS, quality=10, macro_block_size=1
    )


if __name__ == "__main__":
    _render(*sys.argv[1:])
