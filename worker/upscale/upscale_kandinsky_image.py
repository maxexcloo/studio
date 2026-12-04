"""Run Kandinsky ImageSR on the worker's configured PyTorch environment."""

import argparse
import sys
from pathlib import Path


def installed(model):
    return all(
        (model / name).is_file()
        for name in (
            "model_index.json",
            "transformer/config.json",
            "transformer/diffusion_pytorch_model.safetensors",
            "vae/config.json",
            "vae/diffusion_pytorch_model.safetensors",
        )
    )


async def restore(source, output, model, settings, run_command):
    await run_command(
        sys.executable,
        str(Path(__file__).resolve()),
        str(source),
        str(output),
        str(model),
        str(settings["resolution"]),
        str(settings["maxResolution"]),
        str(settings["preScale"]),
        str(settings["seed"]),
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("model", type=Path)
    parser.add_argument("short_edge", type=int)
    parser.add_argument("long_edge", type=int)
    parser.add_argument("pre_scale", type=float)
    parser.add_argument("seed", type=int)
    args = parser.parse_args()

    import torch
    from kandinsky_image_sr import KandinskyImageSRPipeline
    from PIL import Image, ImageOps

    with Image.open(args.source) as original:
        source = ImageOps.exif_transpose(original).convert("RGB")
    width, height = source.size
    target = (args.long_edge, args.short_edge)
    if width < height:
        target = target[::-1]
    working_size = (
        max(1, round(width * args.pre_scale)),
        max(1, round(height * args.pre_scale)),
    )
    if source.size != working_size:
        source = source.resize(working_size, Image.Resampling.LANCZOS)
    scale = max(target[0] / source.width, target[1] / source.height)
    factor = 1 if scale <= 1 else 2 if scale <= 2 else 4

    torch.manual_seed(args.seed)
    pipe = KandinskyImageSRPipeline.from_pretrained(
        args.model, dtype=torch.bfloat16, local_files_only=True
    ).to("cuda")
    pipe.transformer.set_attention_backend("native")
    with torch.inference_mode():
        result = pipe(source, upscale_factor=factor).images[0]
    if result.size != target:
        result = result.resize(target, Image.Resampling.LANCZOS)
    result.save(args.output)


if __name__ == "__main__":
    main()
