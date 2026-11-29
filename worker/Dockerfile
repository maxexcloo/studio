# syntax=docker/dockerfile:1
FROM docker.io/stilldeadcode/radiance:2.4.0 AS radiance

FROM python:3.15.2-slim-trixie AS model-library

ENV HF_HOME=/tmp/huggingface \
    PYTHONDONTWRITEBYTECODE=1
RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources \
    && apt-get --error-on=any update \
    && apt-get --no-install-recommends --yes install ca-certificates curl \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m pip install --no-cache-dir \
        # renovate: datasource=pypi depName=aiohttp
        aiohttp==3.14.5 \
        # renovate: datasource=pypi depName=hf-xet
        hf-xet==1.8.0 \
        # renovate: datasource=pypi depName=huggingface-hub
        huggingface-hub==2.5.0
# Radiance's prebuilt converter uses the host backend but links HIP's libraries.
COPY --from=radiance /opt/radiance/bin/rad-convert /opt/radiance/bin/rad-info /opt/radiance/bin/
COPY --from=radiance /opt/radiance/share /opt/radiance/share
COPY --from=radiance /lib64/ld-linux-x86-64.so.2 /opt/radiance/runtime/ld-linux-x86-64.so.2
COPY --from=radiance /usr/lib/x86_64-linux-gnu /opt/radiance/runtime/lib
COPY --from=radiance /usr/share/doc /opt/radiance/share/doc/system
WORKDIR /opt/studio
COPY worker/comfyui/studio_worker ./studio_worker
COPY LICENSE NOTICE ./
EXPOSE 8188
ENTRYPOINT ["python3", "-c", "from studio_worker.model_routes import serve; serve()"]

FROM docker.io/yanwk/comfyui-boot:rocm-20261119 AS comfyui-boot

FROM comfyui-boot AS sources
COPY worker/install_nodes.py worker/source.json worker/sources.json /opt/studio/
RUN python3 /opt/studio/install_nodes.py fetch /opt/studio/source.json /opt/studio/sources.json /opt/studio/ComfyUI /opt/studio/requirements

FROM comfyui-boot

ENV PIP_BREAK_SYSTEM_PACKAGES=1 \
    PIP_USER=false
RUN python3 -m pip install --no-cache-dir \
    # renovate: datasource=pypi depName=fsspec
    fsspec==2026.9.0 \
    # renovate: datasource=pypi depName=peft
    peft==0.22.0 \
    # renovate: datasource=pypi depName=rotary_embedding_torch
    rotary_embedding_torch==0.9.2 \
    && rm -rf /root/ComfyUI
# The package layer depends only on the requirements files' content, so a source pin bump that
# leaves them unchanged reuses it and replaces only the small source layer below.
COPY worker/install_nodes.py /opt/studio/
COPY --from=sources /opt/studio/requirements /opt/studio/requirements
RUN python3 /opt/studio/install_nodes.py install /opt/studio/requirements
COPY --from=sources /opt/studio/ComfyUI /root/ComfyUI
COPY worker/comfyui/ /root/ComfyUI/custom_nodes/
COPY worker/patches/ /opt/studio/patches/
COPY worker/entrypoint.sh /opt/studio/
RUN python3 /opt/studio/patches/patch_minimax.py /root/ComfyUI \
    && python3 -m compileall -q /root/ComfyUI/custom_nodes/studio_worker
# Update affected runtime packages through the official repositories; other image repositories are unrelated.
RUN sed -i 's|http://download.opensuse.org/|https://download.opensuse.org/|g' /etc/zypp/repos.d/*.repo \
    && zypper --non-interactive refresh repo-oss repo-update \
    && zypper --non-interactive --no-refresh update --repo repo-oss --repo repo-update --no-recommends \
        libpcre2-8-0 libpcre2-16-0 libpcre2-32-0 python313 python313-dbm \
    && zypper clean --all \
    # renovate: datasource=pypi depName=uv
    && python3 -m pip install --no-cache-dir uv==0.13.10
# Radiance's rad-convert converts fine-tunes (studio_worker/convert.py). It comes last, so a
# Radiance update changes only these layers.
COPY --from=radiance /opt/radiance /opt/radiance
COPY --from=radiance /lib64/ld-linux-x86-64.so.2 /opt/radiance/runtime/ld-linux-x86-64.so.2
COPY --from=radiance /usr/lib/x86_64-linux-gnu /opt/radiance/runtime/lib
COPY LICENSE NOTICE /opt/studio/
# Verify the packaged converter, notices and video encoder.
RUN command -v ffprobe \
    && encoders="$(ffmpeg -hide_banner -encoders)" \
    && printf '%s\n' "$encoders" | awk '$2 == "libx264" { video = 1 } $2 == "aac" { audio = 1 } END { exit !(video && audio) }' \
    && test -x /opt/radiance/runtime/ld-linux-x86-64.so.2 \
    && test -x /opt/radiance/bin/rad-convert \
    && test -s /opt/studio/LICENSE \
    && test -s /opt/studio/NOTICE
# Stops a ROCm profiler-registration thread spinning a CPU core while GPU contexts are idle; set
# it to 0 when profiling with ROCm tools.
ENV HSA_TOOLS_DISABLE_REGISTER=1
WORKDIR /root/ComfyUI
EXPOSE 8188
ENTRYPOINT ["/bin/bash", "/opt/studio/entrypoint.sh"]
