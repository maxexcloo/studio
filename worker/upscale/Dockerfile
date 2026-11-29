# syntax=docker/dockerfile:1
ARG ROCM_BASE=docker.io/rocm/pytorch:rocm7.2.4_ubuntu24.04_py3.12_pytorch_release_2.9.1
FROM ${ROCM_BASE}

ENV HSA_TOOLS_DISABLE_REGISTER=1 \
    PYTORCH_CUDA_ALLOC_CONF=backend:native
RUN apt-get update \
    && apt-get install --yes --no-install-recommends ca-certificates ffmpeg git jq libgl1 libglib2.0-0t64 \
    && rm -rf /var/lib/apt/lists/*
COPY worker/sources.json /opt/studio/sources.json
RUN set -eu; \
    source="$(jq -cer '.[] | select(.path | endswith("/ComfyUI-SeedVR2_VideoUpscaler"))' /opt/studio/sources.json)"; \
    git init -q /opt/seedvr2; \
    git -C /opt/seedvr2 fetch --depth 1 "$(printf '%s' "$source" | jq -er .url)" "$(printf '%s' "$source" | jq -er .revision)"; \
    git -C /opt/seedvr2 checkout -q --detach FETCH_HEAD; \
    rm -rf /opt/seedvr2/.git; \
    python3 -c 'from importlib.metadata import version; [print(f"{name}=={version(name)}") for name in ("torch", "torchvision")]' > /tmp/torch-constraints.txt; \
    python3 -m pip install --no-cache-dir --constraint /tmp/torch-constraints.txt \
        --requirement /opt/seedvr2/requirements.txt aiohttp==3.14.5; \
    rm /tmp/torch-constraints.txt
WORKDIR /opt/studio
COPY worker/upscale/*.py ./upscale/
COPY LICENSE NOTICE ./
RUN test ! -e /root/ComfyUI \
    && python3 -c 'import aiohttp, torch; from upscale.server import app_for; assert torch.version.hip' \
    && python3 /opt/seedvr2/inference_cli.py --help >/dev/null \
    && command -v ffprobe \
    && encoders="$(ffmpeg -hide_banner -encoders)" \
    && printf '%s\n' "$encoders" | awk '$2 == "libx264" { video = 1 } $2 == "aac" { audio = 1 } END { exit !(video && audio) }'
EXPOSE 8188
ENTRYPOINT ["python3", "-m", "upscale.server"]
