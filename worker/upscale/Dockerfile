# syntax=docker/dockerfile:1
ARG BASE_IMAGE=docker.io/library/ubuntu:24.04
FROM ${BASE_IMAGE}

ARG DEBIAN_FRONTEND=noninteractive
ENV HSA_TOOLS_DISABLE_REGISTER=1 \
    LD_LIBRARY_PATH=/opt/rocm/lib \
    PATH=/opt/venv/bin:/opt/rocm/bin:${PATH} \
    PYTORCH_CUDA_ALLOC_CONF=backend:native
RUN apt-get update \
    && apt-get install --yes --no-install-recommends ca-certificates curl ffmpeg gcc git jq libgl1 libglib2.0-0t64 libjpeg-dev python3-dev python3-venv \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /opt/venv

ARG ROCM_VERSION=7.2.4
RUN curl -fsSL https://repo.radeon.com/rocm/rocm.gpg.key -o /etc/apt/keyrings/rocm.asc \
    && printf 'deb [arch=amd64 signed-by=/etc/apt/keyrings/rocm.asc] https://repo.radeon.com/rocm/apt/%s noble main\n' "$ROCM_VERSION" > /etc/apt/sources.list.d/rocm.list \
    && printf '%s\n' 'Package: *' 'Pin: release o=repo.radeon.com' 'Pin-Priority: 600' > /etc/apt/preferences.d/rocm
# Keep bulky packages in separate registry blobs so a failed pull can reuse the others.
RUN --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    apt-get update && apt-get install --yes --no-install-recommends hipblaslt
RUN --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    apt-get update && apt-get install --yes --no-install-recommends rocsolver rocsparse
RUN --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    apt-get update && apt-get install --yes --no-install-recommends rccl rocm-llvm
RUN --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    apt-get update && apt-get install --yes --no-install-recommends rocm-ml-libraries

RUN python3 -m pip install --no-cache-dir --find-links "https://repo.radeon.com/rocm/manylinux/rocm-rel-${ROCM_VERSION}/" \
    "triton==3.5.1+rocm${ROCM_VERSION}.gita272dfa8"
RUN python3 -m pip install --no-cache-dir --find-links "https://repo.radeon.com/rocm/manylinux/rocm-rel-${ROCM_VERSION}/" \
    "torch==2.9.1+rocm${ROCM_VERSION}.lw.git39497456"
RUN python3 -m pip install --no-cache-dir --find-links "https://repo.radeon.com/rocm/manylinux/rocm-rel-${ROCM_VERSION}/" \
    "torchvision==0.24.0+rocm${ROCM_VERSION}.gitb919bd0c"

ARG KANDINSKY_IMAGE_REVISION=968896e3842cfba27ec459ece48091fb9d698d5c
COPY worker/sources.json /opt/studio/sources.json
RUN set -eu; \
    source="$(jq -cer '.[] | select(.path | endswith("/ComfyUI-SeedVR2_VideoUpscaler"))' /opt/studio/sources.json)"; \
    git init -q /opt/seedvr2; \
    git -C /opt/seedvr2 fetch --depth 1 "$(printf '%s' "$source" | jq -er .url)" "$(printf '%s' "$source" | jq -er .revision)"; \
    git -C /opt/seedvr2 checkout -q --detach FETCH_HEAD; \
    rm -rf /opt/seedvr2/.git; \
    python3 -c 'from importlib.metadata import version; [print(f"{name}=={version(name)}") for name in ("torch", "torchvision", "triton")]' > /tmp/torch-constraints.txt; \
    python3 -m pip install --no-cache-dir --constraint /tmp/torch-constraints.txt \
        --requirement /opt/seedvr2/requirements.txt aiohttp==3.14.5 \
        "kandinsky-image-sr @ git+https://github.com/kandinskylab/kandinsky-image-sr.git@${KANDINSKY_IMAGE_REVISION}" \
        accelerate==1.13.0 diffusers==0.42.0 pyyaml==6.0.3 transformers==5.20.0; \
    rm /tmp/torch-constraints.txt
WORKDIR /opt/studio
COPY worker/upscale/*.py ./upscale/
COPY LICENSE NOTICE ./
RUN test ! -e /root/ComfyUI \
    && python3 -c 'import aiohttp, torch, torchvision, triton; from upscale.server import app_for; assert torch.version.hip' \
    && python3 -c 'from kandinsky_image_sr import KandinskyImageSRPipeline' \
    && python3 -m unittest upscale.verify_radiance \
    && python3 /opt/seedvr2/inference_cli.py --help >/dev/null \
    && command -v ffprobe \
    && encoders="$(ffmpeg -hide_banner -encoders)" \
    && printf '%s\n' "$encoders" | awk '$2 == "libx264" { video = 1 } $2 == "aac" { audio = 1 } END { exit !(video && audio) }'
EXPOSE 8188
ENTRYPOINT ["python3", "-m", "upscale.server"]
