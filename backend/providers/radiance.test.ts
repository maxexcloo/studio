import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";

import { FormData } from "undici";

import {
  RadianceClient,
  imageRequest,
  radianceImageFits,
  radianceSongGuide,
  retainRadianceSongGuides,
  videoRequest,
} from "./radiance.ts";

const image = {
  model: "qwen-image-2.1-turbo-iq8r",
  prompt: "A lighthouse at dusk",
  width: 1024,
  height: 1024,
  steps: 8,
  cfg: 1,
  seed: 7,
  count: 2,
  rebalance: "off",
  loras: JSON.stringify([{ name: "styles/ink.safetensors", strength: 0.6 }]),
};

test("card history keeps aligned busy samples and excludes previous timestamps", async () => {
  const client = new RadianceClient("http://radiance:8000", async (url) => {
    const since = Number(new URL(String(url)).searchParams.get("since"));
    assert.ok(since === 100 || since === 102);
    return Response.json({
      t: [100, 101.25, 102],
      c: {
        busy0: [1, 0, 0.5],
        busy1: [0, null, 1],
        busy2: [],
        free0: [1, 2, 3],
        "s:model": [0, 1, 2],
      },
    });
  });
  assert.deepEqual(await client.cardHistory(100), {
    at: [101.25, 102],
    cards: [
      { card: 0, busy: [0, 0.5] },
      { card: 1, busy: [null, 1] },
    ],
  });
  assert.equal(await client.cardHistory(102), undefined);
});

test("shutdown aborts a utilisation sample in flight", async () => {
  const shutdown = new AbortController();
  const client = new RadianceClient(
    "http://radiance:8000",
    async (_url, options) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = options?.signal;
        signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
      }),
  );
  const sample = client.cardHistory(100, shutdown.signal);
  shutdown.abort();
  await assert.rejects(sample, { name: "AbortError" });
});

test("an image request sends its exact schedule, guidance and LoRAs", () => {
  assert.deepEqual(imageRequest(image), {
    route: "/v1/images/generations",
    body: {
      model: "qwen-image-2.1-turbo-iq8r",
      prompt: "A lighthouse at dusk",
      size: "1024x1024",
      seed: 7,
      n: 2,
      output_format: "png",
      response_format: "b64_json",
      num_inference_steps: 8,
      guidance_scale: 1,
      negative_prompt: "",
      loras: [{ name: "styles/ink", weight: 0.6 }],
    },
  });
  const edit = imageRequest(image, [new Uint8Array([1]), new Uint8Array([2])]);
  assert.equal(edit.route, "/v1/images/edits");
  assert.equal((edit.body as FormData).getAll("image[]").length, 2);
  assert.equal((edit.body as FormData).get("loras"), '[{"name":"styles/ink","weight":0.6}]');
  const masked = imageRequest(image, [new Uint8Array([1])], "", {
    mask: new Uint8Array([2]),
    transparent: true,
  }).body as FormData;
  assert.ok(masked.get("mask"));
  assert.equal(masked.get("background"), "transparent");
  assert.equal(masked.get("output_format"), "png");
  const fixed = imageRequest({ ...image, steps: undefined }, [new Uint8Array([1])]);
  assert.equal((fixed.body as FormData).has("num_inference_steps"), false);
});

test("an edit reaches Radiance as multipart fields through the default client", async () => {
  let received = "";
  const server = createServer((request, response) => {
    request.setEncoding("latin1");
    request.on("data", (chunk) => (received += chunk));
    request.on("end", () => response.end(JSON.stringify({ data: [{ b64_json: "AQ==" }] })));
  }).listen(0);
  const { port } = server.address() as { port: number };
  const { route, body } = imageRequest(image, [new Uint8Array([1])]);
  await new RadianceClient(`http://127.0.0.1:${port}`).images(
    route,
    body,
    AbortSignal.timeout(5000),
  );
  server.close();
  assert.match(received, /name="model"\r\n\r\nqwen-image-2\.1-turbo-iq8r\r\n/);
  assert.match(received, /name="image\[\]"; filename="image\[\]\.png"/);
});

test("native MOSS images use the 16-pixel grid and take no references", () => {
  for (const model of [
    "moss-image-base-bf16dit",
    "moss-image-sft-bf16dit",
    "kromoss-bf16dit",
    "juggernaut-moss-bf16dit",
    "juggernaut-moss-turbo-beta-bf16dit",
  ]) {
    const values = { ...image, model, width: 1040, height: 1008 };
    const { route, body } = imageRequest(values);
    assert.equal(route, "/v1/images/generations");
    assert.equal((body as Record<string, unknown>).size, "1040x1008");
    assert.equal(radianceImageFits(model, values.width, values.height, 0), true);
    assert.equal(radianceImageFits(model, values.width, values.height, 1), false);
    assert.throws(
      () => imageRequest(values, [new Uint8Array([1])]),
      /does not take reference images/,
    );
  }
  assert.throws(() => imageRequest({ ...image, width: 1040 }), /multiples of 32/);
});

test("the API key authenticates model discovery, JSON generation and multipart edits", async () => {
  const requests: RequestInit[] = [];
  const client = new RadianceClient(
    "http://radiance:8000",
    (async (_url, init) => {
      requests.push(init!);
      return Response.json({ data: [{ id: image.model, b64_json: "AQ==" }] });
    }) as typeof fetch,
    "test-api-key",
  );
  await client.models();
  await client.images("/v1/images/generations", { model: image.model }, AbortSignal.timeout(1000));
  const edit = imageRequest(image, [new Uint8Array([1])]);
  await client.images(edit.route, edit.body, AbortSignal.timeout(1000));
  for (const request of requests)
    assert.equal(new Headers(request.headers).get("authorization"), "Bearer test-api-key");
  assert.equal(new Headers(requests[1].headers).get("content-type"), "application/json");
  assert.equal(new Headers(requests[2].headers).has("content-type"), false);
  assert.equal(requests[2].body, edit.body);

  const local = new RadianceClient(
    "http://localhost:8000",
    (async (_url, init) => {
      assert.equal(new Headers(init?.headers).has("authorization"), false);
      return Response.json({ data: [] });
    }) as typeof fetch,
    "",
  );
  await local.models();
});

test("Krea 2 profiles send guidance in the card's terms, where 0 is unguided", () => {
  const guidance = (cfg: number, family: string) => {
    const { body } = imageRequest({ ...image, model: "kroma-iq8r", cfg }, [], family);
    return (body as Record<string, unknown>).guidance_scale;
  };
  assert.equal(guidance(1, "krea2"), 0);
  assert.equal(guidance(4.5, "krea2"), 3.5);
  assert.equal(guidance(1, "flux3"), 1);
});

test("a video sized for another model's area shrinks to H3's on the 32-pixel grid", () => {
  const { body } = videoRequest({
    model: "minimax-h3-i8",
    prompt: "Waves",
    width: 1024,
    height: 1024,
    frames: 192,
    steps: 30,
    seed: 1,
  });
  assert.equal((body as Record<string, unknown>).size, "992x992");
});

test("H3 Quality stops at a 192-frame clip and FastH3 at 294", () => {
  const video = { prompt: "Waves", width: 1344, height: 768, steps: 8, seed: 1 };
  assert.throws(
    () => videoRequest({ ...video, model: "minimax-h3-i8", frames: 209 }),
    /from 124 to 192/,
  );
  assert.throws(
    () => videoRequest({ ...video, model: "fasth3-8-step-v2-i8", frames: 311 }),
    /from 124 to 294/,
  );
  const seconds = (model: string, frames: number) =>
    (videoRequest({ ...video, model, frames }).body as Record<string, unknown>).seconds;
  assert.equal(seconds("minimax-h3-i8", 192), "8");
  assert.equal(seconds("fasth3-8-step-v2-i8", 294), "12.250");
});

test("H3 opens a clip pinned to frames with MiniMax's alignment line, once", () => {
  const values = {
    model: "minimax-h3-i8",
    prompt: "Waves",
    width: 1344,
    height: 768,
    frames: 192,
    steps: 30,
    seed: 1,
  };
  const bytes = new Uint8Array([1]);
  const prompt = (images: { bytes: Uint8Array; role?: string }[], text = "Waves") =>
    (videoRequest({ ...values, prompt: text }, images).body as FormData).get("prompt");
  const start =
    "For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.";
  const both =
    "How the reference pictures align with the target video \u2014 Picture 1 (from Shot 1) aligns with the 0.00-second mark of the target video; Picture 2 (from Shot 1) aligns with the 8.00-second mark of the target video.";
  const endOnly =
    "How the reference pictures align with the target video \u2014 <Picture 1> (from [Shot 1]) aligns with the 8.00-second mark of the target video.";
  assert.equal(prompt([{ bytes, role: "start" }]), `${start}\n\nWaves`);
  assert.equal(prompt([{ bytes, role: "end" }]), `${endOnly}\n\nWaves`);
  assert.equal(
    prompt([
      { bytes, role: "start" },
      { bytes, role: "end" },
    ]),
    `${both}\n\nWaves`,
  );
  assert.equal(prompt([{ bytes, role: "start" }], `${start}\n\nWaves`), `${start}\n\nWaves`);
  assert.equal((videoRequest(values).body as { prompt: string }).prompt, "Waves");
});

test("The model catalogue keeps observed Song Guide support for the same cold load", async () => {
  const model = { id: "minimax-h3-i8", state: "cold", loads: 5 };
  const observed = {
    ...model,
    state: "resident",
    capabilities: { video_guide_audio: true },
  };
  let served: typeof observed | typeof model = observed;
  const client = new RadianceClient("http://radiance:8000", async () =>
    Response.json({ data: [served] }),
  );
  const previous = await client.models();
  assert.equal(radianceSongGuide(previous, model.id), true);
  const supports = async (current: typeof observed | typeof model) => {
    served = current;
    return radianceSongGuide(retainRadianceSongGuides(await client.models(), previous), model.id);
  };
  assert.equal(await supports(model), true);
  assert.equal(await supports({ ...model, loads: 0 }), false);
  assert.equal(await supports({ ...model, loads: 6 }), false);
  assert.equal(await supports({ ...model, state: "resident" }), false);
  assert.equal(await supports({ ...model, capabilities: { video_guide_audio: false } }), false);
  assert.equal(await supports({ ...model, id: "different-model" }), false);
});

test("A MiniMax H3 soundtrack guide travels as WAV alongside its keyframe", async () => {
  const values = {
    model: "minimax-h3-i8",
    prompt: "Ocean waves",
    width: 1344,
    height: 768,
    frames: 192,
    steps: 50,
    seed: 1,
  };
  const bytes = Uint8Array.of(1, 2, 3);
  const reference = { bytes: Uint8Array.of(4), role: "start" };
  const { body } = videoRequest(values, [reference], { bytes, frame: -1 });
  assert.ok(body instanceof FormData);
  assert.equal(body.get("guide_frame"), "-1");
  const audio = body.get("guide_audio");
  assert.ok(audio instanceof File);
  assert.equal(audio.type, "audio/wav");
  assert.equal(audio.name, "guide_audio.wav");
  assert.deepEqual(new Uint8Array(await audio.arrayBuffer()), bytes);
  assert.ok(body.get("first_frame") instanceof File);
  const noFrame = videoRequest(values, [], { bytes }).body;
  assert.ok(noFrame instanceof FormData);
  assert.equal(noFrame.get("guide_frame"), null);
  assert.throws(() => videoRequest(values, [], { bytes, frame: 192 }), /-192 to 191/);
  assert.throws(() => videoRequest(values, [], { bytes, frame: -193 }), /-192 to 191/);
});

test("video references take their slots' roles: H3 frames or references, LTX-2.5 a first frame", () => {
  const video = { prompt: "Waves", width: 1344, height: 768, frames: 192, steps: 50, seed: 1 };
  const picture = (role?: string) => ({ bytes: new Uint8Array([1]), role });
  const fields = (model: string, images: ReturnType<typeof picture>[], extra = {}) => [
    ...(videoRequest({ ...video, model, ...extra }, images).body as FormData).keys(),
  ];
  assert.deepEqual(
    fields("minimax-h3-i8", [picture("start"), picture("end")], { latent_upscale: 2 }),
    [
      "model",
      "prompt",
      "seconds",
      "size",
      "seed",
      "num_inference_steps",
      "latent_upscale",
      "first_frame",
      "last_frame",
    ],
  );
  assert.deepEqual(fields("minimax-h3-i8", [picture(), picture("reference")]).slice(-2), [
    "ref_image_1",
    "ref_image_2",
  ]);
  assert.throws(
    () => videoRequest({ ...video, model: "minimax-h3-i8" }, [picture("start"), picture()]),
    /not both/,
  );
  // ref2va: each kind numbered from 1 in slot order, a clip's sound beside it, sounds as WAV.
  const wav = new Uint8Array([2]);
  const clip = (sound?: Uint8Array) => ({
    bytes: new Uint8Array([3]),
    kind: "video" as const,
    sound,
  });
  const sound = { bytes: wav, kind: "audio" as const };
  const refs = videoRequest({ ...video, model: "fasth3-8-step-v2-i8" }, [
    picture(),
    clip(),
    clip(wav),
    sound,
  ]).body as FormData;
  assert.equal(refs.get("task"), "ref2va");
  assert.deepEqual(
    [...refs.keys()].filter((key) => key.startsWith("ref_")),
    ["ref_image_1", "ref_video_1", "ref_video_2", "ref_video_audio_2", "ref_audio_1"],
  );
  assert.equal((refs.get("ref_video_1") as File).type, "video/mp4");
  assert.equal((refs.get("ref_audio_1") as File).type, "audio/wav");
  assert.equal(
    (videoRequest({ ...video, model: "minimax-h3-i8" }, [picture()]).body as FormData).get("task"),
    "ref2va",
  );
  assert.throws(
    () => videoRequest({ ...video, model: "minimax-h3-i8" }, [picture("start"), clip()]),
    /not both/,
  );
  assert.throws(
    () =>
      videoRequest(
        { ...video, model: "minimax-h3-i8" },
        Array.from({ length: 4 }, () => sound),
      ),
    /3 reference videos and 3 sounds/,
  );
  // LTX-2.5: its own grid and canvas; the distilled release keeps its eight steps and reaches past
  // 960 × 544 through its latent upsampler; the base is guided.
  const ltx = { width: 1920, height: 1088, frames: 121 };
  assert.deepEqual(fields("ltx-2.5-distilled-iq8r", [picture("start")], ltx), [
    "model",
    "prompt",
    "seconds",
    "size",
    "seed",
    "latent_upscale",
    "input_reference",
  ]);
  const base = videoRequest({
    ...video,
    model: "ltx-2.5-iq8r",
    frames: 121,
    steps: 30,
    cfg: 3,
    width: 960,
    height: 544,
  }).body as Record<string, unknown>;
  assert.deepEqual(
    [base.seconds, base.size, base.num_inference_steps, base.guidance_scale, base.negative_prompt],
    ["5.041", "960x544", 30, 3, ""],
  );
  assert.throws(() => videoRequest({ ...video, model: "ltx-2.5-iq8r" }), /8n \+ 1/);
  assert.throws(
    () => videoRequest({ ...video, model: "ltx-2.5-iq8r", frames: 121 }, [picture("end")]),
    /first frame only/,
  );
});

test("the client reads model states and keeps Radiance's own words on failure", async () => {
  const answers: Record<string, Response> = {
    "/v1/models": Response.json({ data: [{ id: "krea-2-turbo-iq8r", state: "parked", tp: 1 }] }),
    "/v1/images/generations": Response.json(
      { error: { message: "Unknown model: krea-9", type: "invalid_request_error" } },
      { status: 404 },
    ),
  };
  const client = new RadianceClient(
    "http://radiance:8000/",
    (async (url: string) => answers[new URL(url).pathname]) as typeof fetch,
  );
  assert.deepEqual(await client.models(), [{ id: "krea-2-turbo-iq8r", state: "parked", tp: 1 }]);
  await assert.rejects(client.images("/v1/images/generations", {}, AbortSignal.timeout(1000)), {
    message: "Radiance: Unknown model: krea-9",
    status: 404,
  });
});

test("image transport failures preserve the provider, phase and system code", async () => {
  const networkError = new TypeError("fetch failed", {
    cause: Object.assign(new Error("connection detail"), { code: "ECONNRESET" }),
  });
  const reply = new Response(
    new ReadableStream({
      start(controller) {
        controller.error(networkError);
      },
    }),
  );
  const cases = [
    [async () => Promise.reject(networkError), "waiting for a response"],
    [async () => reply, "reading the response"],
  ] as const;
  for (const [fetchImpl, phase] of cases) {
    const client = new RadianceClient("http://radiance:8000", fetchImpl as typeof fetch);
    await assert.rejects(client.images("/v1/images/generations", {}, AbortSignal.timeout(1000)), {
      message: `Radiance: image connection failed while ${phase} (ECONNRESET).`,
    });
  }
});

test("Radiance counts as idle only while its live view shows every card free and no work", async () => {
  const live = (cards: number[], models: object[] = []) =>
    new RadianceClient("http://radiance:8000", (async (url: string) => {
      assert.equal(new URL(url).pathname, "/history");
      return Response.json({ live: { cards: cards.map((busy) => ({ busy })), models } });
    }) as typeof fetch).idle();
  assert.equal(
    await live([0.05, 0.1], [{ id: "krea-2-turbo-iq8r", in_flight: 0, waiting: 0 }]),
    true,
  );
  assert.equal(await live([0.05, 0.6]), false);
  assert.equal(await live([0, 0], [{ id: "krea-2-turbo-iq8r", in_flight: 0, waiting: 1 }]), false);
  const failing = new RadianceClient("http://radiance:8000", (async () => {
    throw new Error("unreachable");
  }) as typeof fetch);
  assert.equal(await failing.idle(), false);
});

test("Radiance counts as busy only with given models while nothing else runs or waits", async () => {
  const live = (models: object[]) =>
    new RadianceClient("http://radiance:8000", (async () =>
      Response.json({
        live: { cards: [{ busy: 1 }], models },
      })) as unknown as typeof fetch).onlyBusyWith(["kromafine", "kromafine-fast"]);
  assert.equal(await live([{ id: "kromafine-fast", in_flight: 1, waiting: 2 }]), true);
  assert.equal(
    await live([
      { id: "qwen", in_flight: 0, waiting: 0 },
      { id: "kromafine", in_flight: 1 },
    ]),
    true,
  );
  assert.equal(await live([{ id: "qwen", in_flight: 0, waiting: 1 }]), false);
  assert.equal(await live([{ id: "kromafine:lora", parent: "kromafine", in_flight: 1 }]), true);
});

test("one-GPU Qwen and Noct fit their actual conditioning limits without constraining FLUX3", () => {
  for (const model of ["qwen-image-2.1-iq8r", "noctq-v4-iq8r"]) {
    // 1792 × 1024 shrinks to 1344 × 768.
    const wide = imageRequest({ ...image, model, width: 1792 }).body as { size: string };
    assert.equal(wide.size, "1344x768");
    assert.throws(
      () => imageRequest({ ...image, model }, Array(4).fill(new Uint8Array([1]))),
      /3 reference/,
    );
    // The two-GPU twin takes 2048 and four references.
    const twin = imageRequest(
      { ...image, model: `${model}-refs`, width: 2048 },
      Array(4).fill(new Uint8Array([1])),
    );
    assert.equal((twin.body as FormData).get("size"), "2048x1024");
  }
  const edit = imageRequest(
    { ...image, model: "flux-3-image-klein-iq8r", width: 1408, height: 1408 },
    Array(10).fill(new Uint8Array([1])),
  );
  assert.equal((edit.body as FormData).getAll("image[]").length, 10);
});

test("Noct preserves the guide or explicit negative and CFG1 explicitly overrides native defaults", () => {
  const request = imageRequest({
    ...image,
    model: "noctq-v4-iq8r",
    cfg: 3,
    steps: 25,
    negative_prompt: "  exact entered negative  ",
  }).body as Record<string, unknown>;
  assert.equal(request.guidance_scale, 3);
  assert.equal(request.num_inference_steps, 25);
  assert.equal(request.negative_prompt, "  exact entered negative  ");
  const off = imageRequest({ ...image, model: "qwen-image-2.1-iq8r", cfg: 1 }).body as Record<
    string,
    unknown
  >;
  assert.equal(off.guidance_scale, 1);
});
