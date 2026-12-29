# Troubleshooting

What Studio's messages mean, how to diagnose issues quickly, and how to fix common self-hosting pitfalls. Activity shows the reason any run failed, and **Retry** reruns it once fixed. Administrators can inspect every account's active, queued and failed work in **Administration › Workers**.

## Diagnostic Tools

- **Validate config without serving:** `studio --config studio.yaml --check` checks your YAML together with stored app settings and names the exact key if anything is invalid.
- **Test upstream services:** **Administration › Connections** checks Radiance, `studio-agent` and every running plugin's service (cloud gateway, Redlib, Civitai) and prints the upstream error.
- **Inspect Radiance telemetry:** **Administration › Radiance** shows live accelerator VRAM, power, temperature and `/history` trends plus loaded model states, and opens Radiance's built-in dashboard via `/admin/radiance/` using Studio's configured API key.
- **Export effective settings:** **Administration › Upkeep › Export Settings** downloads your active non-default configuration as `studio.yaml` with no secret values.
- **Re-run guided setup:** **Administration › Upkeep › Set Up Studio** reopens the setup wizard to test a new Radiance address, switch default models or toggle plugins.
- **Share diagnostics in a bug report:** **Administration › About › Copy Diagnostics** copies your Studio version, browser, screen size, queue state, enabled plugins and Radiance version/fleet with no prompts, images or account names.

Report security vulnerabilities privately as described in [`SECURITY.md`](../SECURITY.md).

## Starting Studio

### A Setting Is Named With "Expected…", "Is Required" or "Not a Setting Here"

Studio stops at the first invalid key in `studio.yaml` and prints its dotted path. Run `studio --config studio.yaml --check` to verify fixes, and compare against [`config/studio.example.yaml`](../config/studio.example.yaml).

### Off Until … Is Set / Off Until … Is On

A turned-on plugin is waiting for either its required secret environment variable (for example, `Off until STUDIO_CIVITAI_API_KEY is set`) or another plugin it depends on (`Off until Taste is on` for Dream). Studio starts without that plugin and preserves its data. Set the environment variable (or enable the dependency) and restart Studio.

### Studio Cannot Write to Its Data Folder

The folder configured by `data-dir` (`/data` in container images) is missing, read-only or owned by another user. Mount a writable volume there, and for container deployments ensure UID/GID `1000:1000` has write permissions.

### Startup Warning About `ffmpeg` and `ffprobe`

Bare binary installs need `ffmpeg` and `ffprobe` on `PATH` for thumbnails and video editing. Install `ffmpeg` (see [`setup.md`](setup.md#prerequisites)) and restart Studio, or use Studio's container image which bundles both.

### Other Devices Cannot Open Studio

Single-user mode (`auth.mode: single-user`) answers only loopback requests from the machine running Studio. For other devices, set `auth.mode` to `local` or `oidc`, `server.host` to `0.0.0.0`, and `server.public-url` to the origin browsers use (over HTTPS for remote hosts).

## Signing In & Reverse Proxy

### That Username and Password Don't Match

Check that you entered your username (not an email address, unless created as one). An administrator can reset a user's password in **Administration › Users**.

### Single Sign-On Returns to the Sign-In Page

- Confirm `server.public-url` is the exact `https://` origin browsers use.
- Register `<server.public-url>/api/auth/callback` as an allowed redirect URI at your identity provider.
- Verify `auth.issuer`, `auth.client-id` and `STUDIO_AUTH_CLIENT_SECRET` (or your custom `auth.client-secret-env`).

If your identity provider is down, set `auth.password-sign-in: true`, create a password administrator with `studio --config studio.yaml create-admin <username>`, and sign in at `/sign-in?password=1`.

### Live Progress Stalls or "Connected" Appears Repeatedly

Studio streams real-time updates over Server-Sent Events (`GET /api/events`). A brief **Connected** notice means the browser's stream reconnected; active jobs keep running in Studio regardless. If progress or chat streaming stalls behind a reverse proxy, disable response buffering for `/api/events` (Studio already sends `X-Accel-Buffering: no`) and increase your proxy's idle read timeout.

### Large Video or Folder Uploads Fail (HTTP 413)

Studio allows files up to 128 MiB each (512 MiB for multi-file imports). Increase your reverse proxy's request body size limit (for example, `client_max_body_size 512m;` in Nginx).

## Connecting to Radiance

### Nothing Answers at … / Studio Can't Find … on Its Network

Give the address as Studio's server reaches Radiance, not as your browser does. Inside Docker Compose or Kubernetes, use the service name (such as `http://radiance:8000` or `http://radiance.radiance.svc:8000`). Use **Administration › Upkeep › Set Up Studio** or **Administration › Connections** to test and update it.

### Radiance Asks for a Key / Radiance Refused Studio's Key

Set `STUDIO_RADIANCE_API_KEY` (or the variable named by `radiance.api-key-env`) to match Radiance's API key and restart Studio.

### Radiance Isn't Answering / Radiance Did Not Answer in Time

Studio could not reach Radiance or timed out waiting for it. Check that Radiance is running and test its address in **Administration › Connections**. Queued runs stay queued and resume automatically once Radiance returns. **Copy Diagnostics** shows whether Radiance answered and which version it runs.

## Runs

### Not Enough Memory Right Now / The Model Could Not Be Loaded Because the Machine's Memory Is in Use

Other resident models hold the VRAM this model needs. Studio retries shortly. An administrator can park or unload models in **Administration › Models**, switch **GPU Use** at the top of Activity, or pause a work type in **Administration › Workers**.

### The Model Took Too Long to Load

A large model was still loading when Studio's timeout elapsed. Retry once **Administration › Models** shows it loaded.

### The Model Failed to Load / Not Supported on This Machine

Radiance could not open the model on this hardware. Check Radiance's logs for the exact error, pick another model, or fix the model entry in Radiance's fleet file.

### Model Files Missing

Radiance advertises the model, but its weight files are missing from the path in `radiance.yaml`. Download them again in **Administration › Files** or restore them on disk.

### Paused After Repeated Failures

A model that fails `generation.pause-after-failures` times in a row is automatically paused for `generation.pause-minutes` so a broken model does not stall the queue, sooner when it cannot load at all. Where a model runs as a pool, its work moves to another member that can make it, and only the broken member is paused. Studio logs what Radiance says went wrong as `Radiance failed to load a model`. An administrator can resume it early in **Administration › Workers**.

### The Generator Is Busy Right Now

Radiance is at full concurrency. The run waits and starts automatically as soon as a slot opens.

### The Run Timed Out

Radiance stopped reporting progress on the run. Retry it; if it happens repeatedly on one model, inspect Radiance's logs for that model.

### Studio Could Not Process the Media File / Studio Could Not Access the Media File

Check that `ffmpeg` and `ffprobe` are installed and on `PATH`, and that Studio's data folder is writable with free disk space.

### Waiting for Storage

Studio can't write to its data folder, or less than 512 MiB is free on its disk. Finished results are kept and new work waits. Free some space or restore write access; Studio looks every 10 seconds and carries on by itself.

### Studio Could Not Save the Finished Result

The data folder works, but saving failed four times, most often because `ffmpeg` could not make a thumbnail. The run isn't repeated by itself. Check Studio's log for the cause, then retry it.

### Following a Run Through Radiance's Logs

Studio logs a `trace` ID with each run and local chat reply it sends to Radiance, and with their errors. Radiance 2.14.0 and later logs the same ID as `trace=` on each request, so search both logs for it.

## Cloud Models

### The Cloud Provider Could Not Complete This Request Due to an Account or Billing Limit

The upstream provider refused the request due to credits, quota or billing limits. **Administration › Connections** shows configured credit balances and dashboard links. Studio automatically moves the job to a suitable local model where one is available.

### The Cloud Provider Is Temporarily Unavailable

The cloud gateway or upstream provider returned a transient error. Retry shortly, or choose a local model.

### Upstream Media URL … Is Outside the Configured Destinations

Your cloud gateway returned an image or video hosted on a different hostname (such as a CDN) than `plugins.cloud.url`. Add that lowercase HTTPS hostname to `plugins.cloud.media-hosts` in **Administration › Connections** or `studio.yaml` and restart Studio.

### A Cloud Model Needs `plugins.cloud.chat`

Setting `assistant.model`, `assistant.away-model` or `models.embedding` to a `cloud/` model requires the secondary cloud text/embedding gateway (`plugins.cloud.chat.url` and `STUDIO_CLOUD_CHAT_API_KEY`).

## Library & studio-agent

### Model Downloads Are Unavailable

Downloads and file management require `studio-agent`. Check **Administration › Connections** and **Administration › About** (which shows `Connected` beside Studio Agent once configured). See [`setup.md`](setup.md#studio-agent) for built-in and standalone setup.

### studio-agent Returns Authentication or Permission Errors

- **Token mismatch:** ensure Studio (`STUDIO_AGENT_API_KEY` or `agent.api-key-env`) and standalone `studio-agent` (`--key-env STUDIO_AGENT_API_KEY`) have the exact same key value.
- **File permissions:** `studio-agent` needs read/write access to Radiance's model directory, LoRA directory and `radiance.yaml`. In Compose, match `RADIANCE_UID` and `RADIANCE_GID` to the folder owner; in Kubernetes, match the volume's `fsGroup` or ownership.

### Upscaling Is Unavailable

No upscaler model is installed or loaded in Radiance. Download one in **Administration › Files**, add it to Radiance's fleet file, and load it in **Administration › Models**.

## Updates

### A New Version of Studio Is Ready

Click **Update** on the banner to load the new build. If an open tab stays on an older build, refresh the browser or use **Administration › About › Reload Studio**.

### Standalone Binary Update Fails or Is Unavailable

- **Running in a container:** self-updates are automatically disabled inside containers; pull the newer container image (`ghcr.io/maxexcloo/studio:latest` or `ghcr.io/maxexcloo/studio-agent:latest`) and restart instead.
- **Directory not writable:** Studio replaces its binary atomically in the same folder, so the directory holding `studio` (or `studio-agent`) must be writable by the user running it.
- **Development build:** `./studio update` and `./studio-agent update` refuse to overwrite a `dev` build unless you pass `--force`.
