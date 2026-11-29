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

## Standalone Upscale

Run the separate `ghcr.io/maxexcloo/studio-upscale-worker:sha-<commit>` image for one
engine per worker. It uses AMD's ROCm PyTorch image and starts Studio's HTTP
worker directly. To build it locally, run
`docker build -f worker/upscale/Dockerfile -t studio-upscale-worker .`.
To publish a candidate for the current `main` commit, dispatch Upscale Worker
on `main` in GitHub Actions.

Set `STUDIO_UPSCALE_ENGINE` to the engine ID,
`STUDIO_UPSCALE_MODEL_DIR` to its local model directory, and `STUDIO_WORKER_TOKEN` to the
same token as Studio. Configure the worker's `backend` as its engine ID and its
only capability as `upscale`, in either `STUDIO_WORKERS` or the Kubernetes
`studio.excloo.dev/backend` and `studio.excloo.dev/capabilities` annotations.
The health check is `/studio/worker`. Use one stable worker ID per engine and deployment.

| Engine ID         | Media  | Worker Setup                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `seedvr2`         | Images | Mount the SEEDVR2 folder with its DiT and VAE weights. The runner comes with the worker image.                                                                                                                                                                                                                                                                                                           |
| `kandinsky-image` | Images | Point `STUDIO_KANDINSKY_IMAGE_PYTHON` at an isolated ROCm PyTorch interpreter with the [Kandinsky ImageSR package](https://github.com/kandinskylab/kandinsky-image-sr/tree/968896e3842cfba27ec459ece48091fb9d698d5c) installed. Mount the [BF16 Diffusers model](https://huggingface.co/kandinskylab/Kandinsky-ImageSR-2.0/tree/44f95143faaac940723baba66e82ad01e8f0cba7).                               |
| `kandinsky-video` | Videos | Point `STUDIO_KANDINSKY_VIDEO_PYTHON` at an isolated ROCm PyTorch interpreter with `diffusers==0.42.0`, Transformers, Accelerate, ImageIO and ImageIO-FFmpeg. Mount the [VSR 2.0 Diffusers bundle](https://huggingface.co/kandinskylab/Kandinsky-6.0-VSR-2.0-distilled2steps-Diffusers/tree/97dec7ebe8b617aecbaac1938d265c7b6cdb35a3). Source clips can have up to 361 frames and last up to 15 seconds. |
| `flashvsr-plus`   | Videos | Set `STUDIO_FLASHVSR_ROOT` to the [FlashVSR+ checkout](https://github.com/OpenImagingLab/FlashVSR_Plus/tree/b515ffc6dba57fdc9ad84c66cadd87d05f27590a#installation) with its `.venv` and Tiny Conditional Decoder. Mount the [Turbo weights](https://huggingface.co/ruchangyao/FlashVSR_plus). FFprobe must be on PATH. The runner uses PyTorch SDPA.                                                     |

Provide the alternative runtimes and weights on the worker or in its deployment
image. The standalone endpoint starts only when its configured interpreter and
model layout are present. SeedVR2 remains the default when available and is the
only engine for Smart Upscale and Face Detail. Verify the variants on the target
ROCm host before enabling them for users. ComfyUI is optional. Face Detail
and SeedVR2 video use a configured ComfyUI worker with the required nodes. A parked upscale worker checks its mounted
model files when it wakes.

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
