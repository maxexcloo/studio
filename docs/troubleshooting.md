# Troubleshooting

What Studio's messages mean and what to do about them. Activity shows a failed run's reason; Retry there runs it again once the cause is fixed. Administrators see every account's unfinished and failed work, and what Radiance is serving, in Administration › Workers.

When reporting a problem, an administrator can use Administration › About › Copy Diagnostics. It holds no prompts, images or names. Report security problems privately, as [`SECURITY.md`](../SECURITY.md) describes.

## Starting Studio

### A Setting Is Named With "Expected…", "Is Required" or "Not a Setting Here"

Studio stops at the first setting in `studio.yaml` it cannot use and names it. `studio --config studio.yaml --check` checks a file without serving, and [`config/studio.example.yaml`](../config/studio.example.yaml) lists every key.

### Off Until … Is Set

A plugin is turned on, but the environment variable holding its key is unset or empty, so Studio started without it. Set the variable and restart Studio, and the plugin is back with its data as it was.

### Studio Cannot Write to Its Data Folder

The data folder (`data-dir`, `/data` in the image) is missing, read-only or owned by another user. Mount a writable folder there.

### Other Devices Cannot Open Studio

Single-user mode answers only the computer Studio runs on. For other devices, set `auth.mode` to `local` or `oidc`, `server.host` to `0.0.0.0` and `server.public-url` to the address people use.

## Signing In

### That Username and Password Don't Match

Check the username, which is not an email address unless it was created as one. An administrator can set a new password in Administration › Users.

### Single Sign-On Returns to the Sign-In Page

`server.public-url` must be the HTTPS address the browser uses, and the provider must allow `<public-url>/api/auth/callback` as a redirect. Check `auth.issuer`, `auth.client-id` and the client secret's environment variable.

## Connecting to Radiance

### Nothing Answers At… / Studio Can't Find… on Its Network

The setup steps try Radiance's address before saving it. Give the address as Studio's server reaches it, not as the browser does: inside Compose or Kubernetes that is the service name, such as `http://radiance:8000`. Administration › Upkeep › Set Up Studio tries another.

### Radiance Asks for a Key / Radiance Refused Studio's Key

Put the key in the environment variable `STUDIO_RADIANCE_API_KEY`, or the one `radiance.api-key-env` names in `studio.yaml`, and restart Studio.

### Radiance Isn't Answering / Radiance Did Not Answer in Time

Studio could not reach Radiance or waited too long for it. Check that Radiance is running and that `radiance.url` is right (Administration › Connections). Waiting runs keep waiting and start when it returns. Copy Diagnostics says whether Radiance answered and which build it runs.

### Connected

Studio's own connection to the browser dropped and came back. Nothing was lost: runs carry on in Studio while a browser is away.

## Runs

### Not Enough Memory Right Now / The Model Could Not Be Loaded Because the Machine's Memory Is in Use

Other models hold the memory this one needs. Studio tries again shortly. An administrator can park or unload models in Administration › Models, or stop a kind of work in Administration › Workers.

### The Model Took Too Long to Load

A large model was still loading when Studio gave up. Retry once an administrator sees it loaded in Administration › Models.

### The Model Failed to Load / Not Supported on This Machine

Radiance could not open the model on this hardware. Radiance's log says why. Choose another model, or correct the model's entry in Radiance's fleet file.

### Model Files Missing

Radiance lists the model but its files are not where the fleet file says. Download them again in Administration › Files, or restore them at that path.

### Paused After Repeated Failures

A model that fails several times in a row is paused for `generation.pause-minutes`, so one broken model does not hold up other work. An administrator can resume it sooner in Administration › Workers.

### The Generator Is Busy Right Now

Radiance is serving as much as it can. The run waits and starts by itself.

### The Run Timed Out

Radiance stopped reporting on the run. Retry it; if it repeats on one model, check Radiance's log for that model.

### Studio Could Not Process the Media File / Studio Could Not Access the Media File

Studio needs `ffmpeg` for thumbnails and video, and a writable data folder with free space.

## Cloud Models

### The Cloud Provider Could Not Complete This Request Due to an Account or Billing Limit

The provider refused the request for credit, quota or account reasons. Administration › Connections shows each provider's remaining credit or links its dashboard. Studio moves the run to a local model where one takes it.

### The Cloud Provider Is Temporarily Unavailable

The gateway or the provider behind it failed. Retry later, or pick a local model.

## Library & Downloads

### Model Downloads Are Unavailable

Downloads need studio-agent, which manages Radiance's files. Administration › About shows `Connected` beside Studio Agent once it is set up; [`setup.md`](setup.md) describes the three ways to run it.

### Upscaling Is Unavailable

No upscaler is installed or loaded in Radiance. An administrator downloads one in Administration › Files, adds it to Radiance, then loads it in Administration › Models.

## Updates

### A New Version of Studio Is Ready

Update reloads onto the new build. If a page stays on an old build, reload the browser, or an administrator can use Administration › About › Reload Studio to load the newest one.
