/**
 * A stand-in ComfyUI for tests: the HTTP routes Studio calls, and the
 * progress WebSocket (enough of RFC 6455 to send text frames). Each queued
 * prompt waits until the test finishes it, so a test can send progress first.
 */
import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo, Socket } from "node:net";
import type { Duplex } from "node:stream";

import type { Graph } from "../domain/workflow-modes.ts";

type PromptBody = {
  prompt_id?: string;
  client_id?: string;
  extra_data?: Record<string, unknown>;
  prompt?: Graph;
};
type QueuedPrompt = PromptBody & { id: string };
type FakeComfyOptions = {
  objectInfo?: object;
  systemStats?: object;
  version?: string;
  outputFiles?: ReadonlyMap<string, Buffer>;
  acknowledgePrompt?: (prompt: QueuedPrompt) => boolean | Promise<boolean>;
};

/** The node classes and option lists used by the test workflows. */
export function fixtureObjectInfo() {
  const emptyOptions = () => [[] as string[]];
  return {
    CheckpointLoaderSimple: { input: { required: { ckpt_name: emptyOptions() } } },
    CLIPTextEncode: {},
    CreateVideo: {},
    EmptyHunyuanLatentVideo: {},
    EmptyLatentImage: {},
    ImageCompositeMasked: {},
    ImageScale: {},
    KSampler: {
      input: { required: { sampler_name: [["euler"]], scheduler: [["normal"]] } },
    },
    LoadImage: {},
    LoadImageMask: {},
    LoraLoader: { input: { required: { lora_name: emptyOptions() } } },
    RepeatImageBatch: {},
    SaveImage: {},
    SaveVideo: {},
    SetLatentNoiseMask: {},
    UNETLoader: { input: { required: { unet_name: emptyOptions() } } },
    VAEDecode: {},
  };
}

function frame(text: string) {
  const payload = Buffer.from(text);
  const length = payload.length;
  const header =
    length < 126
      ? Buffer.from([0x81, length])
      : length < 65536
        ? Buffer.from([0x81, 126, length >> 8, length & 255])
        : Buffer.concat([
            Buffer.from([0x81, 127]),
            (() => {
              const size = Buffer.alloc(8);
              size.writeBigUInt64BE(BigInt(length));
              return size;
            })(),
          ]);
  return Buffer.concat([header, payload]);
}

export async function startFakeComfy({
  objectInfo = {},
  systemStats = {},
  version = "0.34.1",
  outputFiles = new Map(),
  acknowledgePrompt,
}: FakeComfyOptions = {}) {
  const prompts: QueuedPrompt[] = [];
  const requests: { method: string | undefined; pathname: string }[] = [];
  const uploads: Buffer[] = [];
  const history: Record<string, object> = {};
  const sockets = new Map<string, Duplex>();
  const connections = new Set<Socket>();
  const waiting = new Map<string, () => void>();
  let promptWaiting: ((prompt: QueuedPrompt) => void) | undefined;
  // Runs that left the queue: finished (into history) or dropped (a restart).
  const ended = new Set<string>();
  const deleted: string[] = [];
  let down = false;
  let count = 0;

  const json = (res: http.ServerResponse, status: number, value: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(value));
  };
  const readBody = <T>(req: http.IncomingMessage) =>
    new Promise<T>((resolve) => {
      let text = "";
      req.on("data", (chunk) => {
        text += chunk;
      });
      req.on("end", () => {
        try {
          resolve(JSON.parse(text || "{}"));
        } catch {
          resolve({} as T);
        }
      });
    });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url!, "http://localhost");
    requests.push({ method: req.method, pathname: url.pathname });
    // Out of reach, the way a proxy in front of a stopped ComfyUI answers.
    if (down) return json(res, 503, { error: "down" });
    if (
      req.method === "GET" &&
      url.pathname === "/view" &&
      outputFiles.has(url.searchParams.get("filename")!)
    ) {
      res.writeHead(200, { "content-type": "image/png" });
      return res.end(outputFiles.get(url.searchParams.get("filename")!));
    }
    if (req.method === "POST" && url.pathname === "/upload/image") {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      uploads.push(Buffer.concat(chunks));
      return json(res, 200, { name: `fixture-input-${uploads.length}.png` });
    }
    if (req.method === "POST" && url.pathname === "/prompt") {
      const body = await readBody<PromptBody>(req);
      count += 1;
      // A current ComfyUI takes the id the client chose.
      const id = body.prompt_id || `prompt-${count}`;
      const prompt = { id, ...body };
      prompts.push(prompt);
      if (acknowledgePrompt && !(await acknowledgePrompt(prompt))) {
        res.destroy();
        return;
      }
      json(res, 200, { prompt_id: id, number: count, node_errors: {} });
      promptWaiting?.(prompts.at(-1)!);
      return;
    }
    if (req.method === "GET" && url.pathname.startsWith("/history/")) {
      const id = decodeURIComponent(url.pathname.slice("/history/".length));
      json(res, 200, history[id] ? { [id]: history[id] } : {});
      return;
    }
    if (req.method === "GET" && url.pathname === "/history") {
      const limit = Number(url.searchParams.get("max_items"));
      return json(
        res,
        200,
        limit > 0 ? Object.fromEntries(Object.entries(history).slice(-limit)) : history,
      );
    }
    if (req.method === "POST" && url.pathname === "/history") {
      const body = await readBody<{ delete?: string[] }>(req);
      for (const id of body.delete || []) {
        deleted.push(id);
        delete history[id];
      }
      res.writeHead(200);
      res.end();
      return;
    }
    if (req.method === "GET" && url.pathname === "/queue") {
      return json(res, 200, {
        queue_running: prompts
          .filter((item) => !ended.has(item.id))
          .map((item) => [0, item.id, item.prompt, item.extra_data || {}, []]),
        queue_pending: [],
      });
    }
    if (req.method === "GET" && url.pathname === "/object_info") return json(res, 200, objectInfo);
    if (req.method === "GET" && url.pathname === "/system_stats") {
      return json(res, 200, {
        system: {
          comfyui_version: version,
          os: "posix",
          python_version: "3.12",
          pytorch_version: "2.8.0",
        },
        devices: [{ name: "Fake GPU", type: "cuda", vram_total: 24e9, vram_free: 20e9 }],
        ...systemStats,
      });
    }
    if (req.method === "GET" && url.pathname === "/internal/folder_paths")
      return json(res, 200, {});
    if (req.method === "POST" && ["/queue", "/interrupt", "/free"].includes(url.pathname))
      return json(res, 200, {});
    json(res, 404, { error: "not in the fake" });
  });

  server.on("connection", (socket) => {
    connections.add(socket);
    socket.on("close", () => connections.delete(socket));
  });
  server.on("upgrade", (req, socket) => {
    const url = new URL(req.url!, "http://localhost");
    const accept = crypto
      .createHash("sha1")
      .update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        "",
        "",
      ].join("\r\n"),
    );
    const clientId = url.searchParams.get("clientId") || "";
    sockets.set(clientId, socket);
    socket.on("error", () => {});
    socket.on("close", () => {
      if (sockets.get(clientId) === socket) sockets.delete(clientId);
    });
    waiting.get(`socket:${clientId}`)?.();
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    url,
    prompts,
    uploads,
    requests,
    /** Resolves with the next prompt queued (or the last one, if one already came). */
    nextPrompt: () =>
      new Promise<QueuedPrompt>((resolve) => {
        promptWaiting = resolve;
      }),
    /** Resolves once the job's progress socket is connected. */
    socketFor: (clientId: string) =>
      new Promise<void>((resolve) =>
        sockets.has(clientId) ? resolve() : waiting.set(`socket:${clientId}`, resolve),
      ),
    connected: (clientId: string) => sockets.has(clientId),
    /** Stops (or resumes) answering: every route fails with 503 meanwhile. */
    setDown(value: boolean) {
      down = Boolean(value);
    },
    /** History entries Studio asked ComfyUI to delete. */
    deleted,
    /** Forgets a run without a result, as a ComfyUI restart does. */
    drop(promptId: string) {
      ended.add(promptId);
    },
    send(clientId: string, message: unknown) {
      sockets.get(clientId)?.write(frame(JSON.stringify(message)));
    },
    /** Records the run's result, the way ComfyUI's /history reports it. */
    finish(
      promptId: string,
      { outputs = {}, error = null }: { outputs?: object; error?: object | null } = {},
    ) {
      const queued = prompts.find((item) => item.id === promptId);
      // [number, prompt_id, graph, extra_data, outputs to run], as ComfyUI keeps it.
      const prompt = [
        0,
        promptId,
        queued?.prompt || {},
        { ...queued?.extra_data, client_id: queued?.client_id },
        [],
      ];
      ended.add(promptId);
      history[promptId] = error
        ? {
            prompt,
            outputs: {},
            status: {
              status_str: "error",
              completed: false,
              messages: [["execution_error", error]],
            },
          }
        : { prompt, outputs, status: { status_str: "success", completed: true, messages: [] } };
    },
    close() {
      for (const socket of connections) socket.destroy();
      return new Promise<Error | undefined>((resolve) => server.close(resolve));
    },
  };
}
