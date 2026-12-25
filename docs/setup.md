# Setup

How to run Studio in each environment, and what its optional parts need. [`features.md`](features.md) describes what Studio does, [`configuration.md`](configuration.md) lists what each service and plugin needs, and [`troubleshooting.md`](troubleshooting.md) explains Studio's messages.

## Samples

Studio needs a Radiance server, and ffmpeg for thumbnails and video: `brew install ffmpeg` on macOS, `sudo apt install ffmpeg` on Debian and Ubuntu or `winget install ffmpeg` on Windows.

| Sample                                                                                      | Sign-In                 | Cloud Models | studio-agent                            |
| ------------------------------------------------------------------------------------------- | ----------------------- | ------------ | --------------------------------------- |
| The binary or `docker run`, with no file                                                    | None, for this computer | Off          | Run by Studio, once its folders are set |
| [`config/compose.yaml`](../config/compose.yaml) with [`studio.yaml`](../config/studio.yaml) | Usernames and passwords | Off          | Its own container                       |
| [`config/kubernetes.yaml`](../config/kubernetes.yaml)                                       | Single sign-on          | On           | Optional                                |

- **Binary:** Studio keeps its data in `data`, in the folder it starts from. On Windows, download [`studio-Windows-x86_64.exe`](https://github.com/maxexcloo/studio/releases/latest/download/studio-Windows-x86_64.exe) and run it.
- **Docker or Podman:** the container uses the host's network, since single-user mode answers only this computer. Podman takes the same commands (`podman run`, `podman compose`).
- **Compose:** copy [`config/.env.example`](../config/.env.example) to `config/.env` and fill it in first. The first visit sets up Studio's administrator.
- **Kubernetes:** the manifest runs Studio beside a Radiance already in the cluster, and its first lines give the namespace and secret to create.

## First Visit

A new Studio opens its setup steps for its first administrator. Each step can be skipped, applies what it changes and has its usual place in Administration:

1. **Your Account:** who you are and how people sign in. With local accounts, the first visit makes the administrator just before.
2. **Connect Radiance:** its address, found by itself at <http://localhost:8000> or `http://radiance:8000`, and tried before it is saved. A failure says why: nothing answers, the name isn't found, a key is wanted or refused, or something else is there.
3. **Choose Models:** the image, video and text models new work starts with, and those Studio captions, searches and writes with. Studio picks one for each job Radiance has a model for.
4. **Choose Plugins:** a switch for each, with what an off one still needs. Studio restarts to apply them.
5. **Make a First Picture:** a prompt to try, which Images shows as it is made.

Administration › Upkeep › Set Up Studio opens them again. A Studio already in use when it gained these steps doesn't show them by itself. A value set in `studio.yaml` shows locked.

Some things stay outside the app, as they decide how Studio starts or are secret. Set these first, or later and then restart Studio:

- Radiance itself, with at least one image model, and ffmpeg.
- Sign-in, the server's address and HTTPS, in `studio.yaml`, for anyone but this computer.
- Keys, each in its environment variable, with no line in `studio.yaml`: `STUDIO_RADIANCE_API_KEY` if Radiance wants one, `STUDIO_CIVITAI_API_KEY`, `STUDIO_CLOUD_API_KEY`, and `STUDIO_MCP_SIGNING_KEY` and `STUDIO_SHARES_SIGNING_KEY`, which `openssl rand -hex 32` makes. [`configuration.md`](configuration.md#environment-variables) lists them all.
- A Redlib instance for the Reddit plugin, whose address the app takes.

## Accounts

- **First administrator:** with local accounts, `studio --config studio.yaml create-admin <username>` makes one without a browser, reading the password from `STUDIO_ADMIN_PASSWORD` or its input.
- **Single sign-on:** turning on `auth.password-sign-in` lets that administrator sign in at `/sign-in?password=1` while the identity provider is out.
- **Refused prompts:** Studio refuses sexualised work with anyone who isn't clearly an adult. `studio --config studio.yaml find-refused` lists existing media like it, from its prompt, caption or tags, by account and media ID split into clear and unclear matches with a count for each youth term, and counts such jobs and Recent prompts, without changing or printing them. `find-refused --delete-clear` counts the clear matches and, given that exact count (`find-refused --delete-clear <count>`), deletes them for good through the gallery's own delete, with the finished jobs, Recent prompts, Taste discards and Dream cards like them, printing counts only.

## studio-agent

studio-agent (`cmd/studio-agent`) is optional and lets administrators manage Radiance's model and LoRA files and fleet file from the app:

- **Compose:** the `agent` service, which `agent.url` names.
- **Kubernetes:** the `ghcr.io/maxexcloo/studio-agent` image beside Radiance with its models mounted, named by `agent.url` with the key both share in `STUDIO_AGENT_API_KEY`, as the end of `config/kubernetes.yaml` shows.
- **One computer:** set `agent.model-dir`, `agent.lora-dir` and `agent.radiance-config`, and Studio runs it itself.

## Use From Other Apps

Set `STUDIO_MCP_SIGNING_KEY` to what `openssl rand -hex 32` makes, restart Studio and turn on the MCP plugin in Administration › Plugins, then make a token in Settings › MCP. Studio's endpoint is `<its address>/mcp`, and each client sends the token as a bearer token.

LibreChat, in `librechat.yaml`:

```yaml
mcpServers:
  studio:
    type: streamable-http
    url: https://studio.example.com/mcp
    serverInstructions: true
    headers:
      Authorization: "Bearer ${STUDIO_MCP_TOKEN}"
    requestHeaders:
      X-Studio-Conversation-Id: "{{LIBRECHAT_BODY_CONVERSATIONID}}"
      X-Studio-Turn-Id: "{{LIBRECHAT_BODY_PARENTMESSAGEID}}"
```

The two `X-Studio` headers are optional, for any client: they file each conversation's results as their own run, and without them a client's work is filed under its token. Each is an ID of up to 128 letters, digits, dots, dashes or underscores; Studio ignores any other value.

Open WebUI: in Admin Settings › External Tools, add a server of type MCP (Streamable HTTP) with the URL above, Auth set to Bearer and the token.

## Develop

Use [Mise](https://mise.jdx.dev/) for the tools and tasks. Studio runs in single-user mode, with no sign-in, unless `studio.yaml` says otherwise:

```sh
mise run setup
mise run build
go run ./cmd/fake-radiance
./studio
STUDIO_ORIGIN=http://127.0.0.1:8787 npm run dev --prefix frontend
```

Run the last three in their own terminals. `fake-radiance` serves images, videos, chat and embeddings without a model or GPU; give Studio its address, <http://127.0.0.1:8090>, in the setup steps. The last serves the web app with hot reload.

`go vet ./... && go test -vet=off ./...` runs the Go checks, `npm run check && npm test` in `frontend` the web checks, and `mise run browser` the browser specs in the Playwright container (Podman or Docker).
