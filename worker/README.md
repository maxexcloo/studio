# Studio Worker

Build from the Studio checkout with `docker build -f worker/Dockerfile -t studio-worker .`.
The image is for AMD GPUs with ROCm. It contains ComfyUI, Studio custom nodes and Radiance's `rad-convert` with
its isolated libraries. `source.json` pins ComfyUI; `sources.json` pins custom nodes.
Studio's custom nodes live in `comfyui/` and are copied directly from this
checkout into `/root/ComfyUI/custom_nodes/` during the worker build.

The image starts ComfyUI on port 8188 with arguments from `CLI_ARGS`. Supply
model directories and GPU placement in the deployment.

For model transfers on a CPU worker, build the standalone image with
`docker build --target model-library -f worker/Dockerfile -t studio-model-library .`.
The GPU worker image also serves the library when started with `--model-library`.
Mount the shared model folder read-write at `STUDIO_MODEL_LIBRARY_DIR` and the
Radiance image model folder read-write at `RADIANCE_IMAGE_MODELS` for Library › Convert to
Radiance. Set the same nonempty `STUDIO_WORKER_TOKEN` as Studio, then set
`STUDIO_MODEL_LIBRARY_URL` in Studio to this service's internal HTTP address on port 8188.
The worker answers the readiness probe at `/studio/worker`. The Worker workflow publishes
`ghcr.io/maxexcloo/studio-model-library:sha-<commit-sha>` from `main`. To use it in Kubelab,
switch the model-library deployment image to that tag and keep its service, token and mounts.

Run the same image with `--seedvr2` for standalone gallery image and video
upscaling. Mount the model library's `SEEDVR2` folder read-only at
`STUDIO_SEEDVR2_MODEL_DIR` and set the shared `STUDIO_WORKER_TOKEN`.
For a direct worker, add it to `STUDIO_WORKERS` with `"backend":"seedvr2"`
and `"capabilities":["upscale"]`. For a managed workload, set the `backend`
and `capabilities` annotations to `seedvr2` and `upscale`, respectively. Use
`image` for the workload kind label and mount the same weights that the CPU
model library inventories. Probe
`/studio/worker` on port 8188. Face Detail and Smart Upscale still use
ComfyUI when available.

Studio starts and stops workers by scaling their Kubernetes deployments between 0
and 1 replicas; see
[runtime control](../CONFIGURATION.md#runtime-control) for
the labels and annotations a deployment needs and the service account role.
Workers without them stay unmanaged. Media output saving retains admission until
finished, so a switch waits for it.

For operator-controlled native Krea checkpoint staging, run `python worker/comfyui/studio_worker/convert.py --help` from the checkout. Supply `--plan` for a header-only preview and `--reference` to require the tensor names and shapes of an existing pipeline; supported source float precisions are preserved. Actual staging refuses an existing destination; the native `rad-convert` recipe validates the complete model before installation.

CPU checks: `node --test backend/runtime/*.test.ts` and `mise run test:python`; no
GPU is needed. GPU startup and actual inference need separate deployment
verification.
