import assert from "node:assert/strict";
import test from "node:test";

import type { PromptWriter } from "../domain/taste.ts";
import { writerGuide } from "../domain/writing-standard.ts";
import { temporaryFolder } from "../fixtures/temporary.ts";
import { seedUncensoredStyles } from "../fixtures/uncensored-styles.ts";
import {
  createThinkFilter,
  gatewaySettings,
  readServerSentEvents,
  stripThinking,
} from "../providers/assistant.ts";
import {
  type LoraInfo,
  cleanPrompt,
  createAssistant,
  draftedProfile,
  matchVideoLoras,
  preFilterLoras,
  validDraftGuide,
} from "./assistant.ts";
import { flux3Upsampler } from "./prompt-upsamplers.ts";

// Isolated from the real data folder, with a synthetic Uncensored preset for "Uncensored runs on
// the assistant model" below: the live deployment's own uncensored wording is not test data.
process.env.STUDIO_DATA_DIR = temporaryFolder("studio-assistant-");
seedUncensoredStyles(process.env.STUDIO_DATA_DIR);

const gateway = (extra = {}): NodeJS.ProcessEnv => ({
  STUDIO_ASSISTANT_URL: "http://bifrost.invalid:4000",
  STUDIO_ASSISTANT_KEY: "fixture-key",
  STUDIO_ASSISTANT_CLOUD_MODEL: "cloud/auto",
  STUDIO_ASSISTANT_UNCENSORED_CLOUD_MODEL: "cloud/uncensored",
  ...extra,
});
const quiet = { info: () => "", warn: () => "" };
const capture = (lines: string[]) => (line: string) => {
  lines.push(line);
  return line;
};
const defaultWriter = (writer: Pick<PromptWriter, "uncensored" | "censoredOnly">) =>
  writer as PromptWriter;
type Assistant = NonNullable<ReturnType<typeof createAssistant>>;
type Guide = NonNullable<NonNullable<Parameters<Assistant["rewrite"]>[0]>["guide"]>;
const profile = { id: "custom:fixture", label: "Fixture Image", kind: "image", family: "krea2" };
const encoder = new TextEncoder();
/** A text/event-stream response that sends `chunks` (strings) as they are, split wherever the test wants. */
const sse = (chunks: string[]) =>
  new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
const event = (content: string) =>
  `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`;
const json = (content: unknown) => Response.json({ choices: [{ message: { content } }] });

type ContentPart = { type: string; text: string; image_url: { url: string } };
type GatewayRequest = {
  model: string;
  stream?: boolean;
  temperature?: number;
  reasoning_effort?: string;
  response_format?: { type: string };
  messages: [{ content: string }, { content: string | ContentPart[] }];
};

/** A fake gateway: `/v1/models` answers from `models`, completions from `reply(body)`. */
function fakeGateway(
  reply: (body: GatewayRequest, options: RequestInit) => Response | Promise<Response>,
  { models = ["cloud/auto", "cloud/vision", "local/auto"] } = {},
) {
  const calls: {
    url: string;
    body: GatewayRequest;
    authorization: string | undefined;
    signal?: AbortSignal | null;
  }[] = [];
  const fetchImpl: typeof fetch = async (input, options = {}) => {
    const url = input as string;
    if (url.endsWith("/v1/models")) return Response.json({ data: models.map((id) => ({ id })) });
    const body: GatewayRequest = JSON.parse(options.body as string);
    calls.push({
      url,
      body,
      authorization: (options.headers as Record<string, string>).Authorization,
      signal: options.signal,
    });
    return reply(body, options);
  };
  return { fetchImpl, calls };
}

test("settings read the gateway, whose model is the cloud model", async () => {
  assert.equal(gatewaySettings({}), null);
  assert.throws(
    () => gatewaySettings({ STUDIO_ASSISTANT_URL: "http://x.invalid" }),
    /needs STUDIO_ASSISTANT_KEY/,
  );
  const plain = gatewaySettings(gateway());
  assert.ok(plain);
  assert.deepEqual(
    [plain.endpoint, plain.root, plain.cloud],
    [
      "http://bifrost.invalid:4000/v1/chat/completions",
      "http://bifrost.invalid:4000",
      "cloud/auto",
    ],
  );
  // Cloud unless Studio's default text model is local, and then only while a local text workload runs.
  const environment = gateway();
  let local: { model: string; vision: boolean } | null = null;
  const engine = createAssistant(environment, { localText: async () => local });
  assert.ok(engine);
  const writer = defaultWriter({ uncensored: false });
  environment.STUDIO_DEFAULT_TEXT_PROFILE = "local/auto";
  assert.deepEqual(
    [await engine.model("title", false, writer), await engine.supportsVision(writer)],
    ["cloud/auto", true],
  );
  local = { model: "local/auto", vision: false };
  assert.deepEqual(
    [await engine.model("title", false, writer), await engine.supportsVision(writer)],
    ["local/auto", false],
  );
  // local/auto is uncensored itself.
  assert.equal(await engine.model("caption", true, writer), "local/auto");
  delete environment.STUDIO_DEFAULT_TEXT_PROFILE;
  assert.deepEqual(
    [await engine.model("title"), await engine.supportsVision()],
    ["cloud/auto", true],
  );
  local = null;
  assert.equal(await engine.model("rewrite", true), "cloud/uncensored");
  environment.STUDIO_ASSISTANT_CLOUD_MODEL = "cloud/vision";
  delete environment.STUDIO_ASSISTANT_UNCENSORED_CLOUD_MODEL;
  assert.equal(await engine.model("rewrite", true), "cloud/vision");
  environment.STUDIO_ASSISTANT_CLOUD_MODEL = "cloud/deepseek-flash";
  environment.STUDIO_ASSISTANT_UNCENSORED_CLOUD_MODEL = "cloud/deepseek-flash-uncensored";
  assert.equal(await engine.model("rewrite", true), "cloud/deepseek-flash-uncensored");
  assert.equal(await engine.model("rewrite", false), "cloud/deepseek-flash");
  assert.equal(createAssistant({}), null);
});

test("text asks for Studio's default text model, uncensored only where it may", async () => {
  const environment = gateway();
  let local: { model: string; vision: boolean } | null = { model: "local/auto", vision: false };
  const engine = createAssistant(environment, { localText: async () => local });
  assert.ok(engine);
  const write = (uncensored: boolean) =>
    engine.model("rewrite", false, defaultWriter({ uncensored }));
  assert.deepEqual([await write(true), await write(false)], ["cloud/uncensored", "cloud/auto"]);
  environment.STUDIO_DEFAULT_TEXT_PROFILE = "cloud/vision";
  assert.equal(await write(false), "cloud/vision");
  environment.STUDIO_DEFAULT_TEXT_PROFILE = "local/qwen3.8-27b-uncensored";
  assert.equal(await write(true), "local/qwen3.8-27b-uncensored");
  // An uncensored default an account may not use gives way.
  assert.equal(await write(false), "local/auto");
  assert.equal(await engine.supportsVision(defaultWriter({ uncensored: false })), false);
  // Local's default waits for a running local text workload; until then Cloud's is used.
  local = null;
  assert.equal(await write(false), "cloud/auto");
});

test("Dream's restricted text uses a permitted model only on the default text model's side", async () => {
  const environment = gateway();
  let model = "local/auto";
  const engine = createAssistant(environment, {
    localText: async () => ({ model, vision: false }),
  });
  assert.ok(engine);
  const writer = defaultWriter({ uncensored: false, censoredOnly: true });
  environment.STUDIO_DEFAULT_TEXT_PROFILE = "local/auto";
  await assert.rejects(engine.model("dream", false, writer), /No text model is available/);
  model = "local/qwen3.8-27b-iq4r";
  await assert.rejects(engine.model("dream", false, writer), /No text model is available/);
  environment.STUDIO_DEFAULT_TEXT_PROFILE = model;
  await assert.rejects(engine.model("dream", false, writer), /No text model is available/);
  assert.equal(await engine.model("dream", false, defaultWriter({ uncensored: true })), model);
  environment.STUDIO_DEFAULT_TEXT_PROFILE = "local/standard";
  assert.equal(await engine.model("animate", false, writer), "local/standard");
  environment.STUDIO_DEFAULT_TEXT_PROFILE = "cloud/uncensored";
  assert.equal(await engine.model("dream", false, writer), "cloud/auto");
});

test("gateway settings are all or nothing and name an OpenAI-compatible endpoint", () => {
  assert.equal(gatewaySettings({}), null);
  assert.throws(
    () => gatewaySettings({ STUDIO_ASSISTANT_KEY: "fixture-key" }),
    /needs STUDIO_ASSISTANT_URL, STUDIO_ASSISTANT_CLOUD_MODEL/,
  );
  const at = (url: string) => gateway({ STUDIO_ASSISTANT_URL: url });
  assert.throws(() => gatewaySettings(at("ftp://gateway.invalid")), /absolute HTTP\(S\) URL/);
  assert.throws(
    () => gatewaySettings(at("http://user:secret@gateway.invalid")),
    /without credentials/,
  );
  for (const [url, endpoint] of [
    ["http://bifrost.invalid:4000", "http://bifrost.invalid:4000/v1/chat/completions"],
    ["http://bifrost.invalid:4000/v1/", "http://bifrost.invalid:4000/v1/chat/completions"],
    [
      "https://gateway.invalid/api/v1/chat/completions",
      "https://gateway.invalid/api/v1/chat/completions",
    ],
  ])
    assert.equal(gatewaySettings(at(url))!.endpoint, endpoint);
});

test("the writer guide drops sources, licences, review dates, sampling and operator notes at every level", () => {
  const guide = JSON.parse(
    writerGuide({
      summary: "S",
      licence: "Adapted from the maker's guide.",
      sources: ["x"],
      reviewed_on: "d",
      sampling: { steps: 8 },
      operator: ["Run it at 8 steps."],
      mode: {
        id: "m",
        rules: ["R", "Turbo uses 8 steps and CFG 1 with Euler.", "At CFG 1 describe the result."],
        sources: ["y"],
      },
    }),
  );
  assert.deepEqual(guide, {
    summary: "S",
    mode: { id: "m", rules: ["R", "At CFG 1 describe the result."] },
  });
});

test("think blocks are stripped from whole replies and from streams split anywhere", () => {
  assert.equal(stripThinking("<think>plan</think>\nA cabin."), "A cabin.");
  assert.equal(
    stripThinking("reasoning only, opened by the template</think> A cabin."),
    "A cabin.",
  );
  assert.equal(stripThinking("A cabin. <THINK>unfinished"), "A cabin.");
  const reply =
    "<think>first I will consider the light</think>  A warm cabin <think>again</think>at dusk.";
  for (let size = 1; size <= 12; size += 1) {
    const filter = createThinkFilter();
    let shown = "";
    for (let index = 0; index < reply.length; index += size)
      shown += filter.push(reply.slice(index, index + size));
    shown += filter.flush();
    assert.equal(shown, "A warm cabin at dusk.", `chunks of ${size}`);
  }
  assert.equal(cleanPrompt('```\nPrompt: "A cabin at dusk."\n```'), "A cabin at dusk.");
  // Blank lines between sections stay; runs of them and stray spaces fold.
  assert.equal(cleanPrompt("a: one  \n\n\n\n b: two\nc"), "a: one\n\nb: two\nc");
});

test("server-sent events parse across chunk boundaries, skip comments and stop at [DONE]", async () => {
  const events = [];
  const body = sse([
    ": keep-alive\n\n",
    'data: {"a"',
    ":1}\r\n\r\ndata: not json\n\n",
    'data: {"b":2}\n\ndata: [DONE]\n\ndata: {"c":3}\n\n',
  ]).body;
  for await (const item of readServerSentEvents(body!)) events.push(item);
  assert.deepEqual(events, [{ a: 1 }, { b: 2 }]);
});

test("a rewrite streams visible text, returns the cleaned prompt, and logs no prompt text", async () => {
  const { fetchImpl, calls } = fakeGateway(() =>
    sse([
      event("<think>hidden"),
      event(" plan</think>A secret cabin"),
      event(" at dusk, warm window light."),
      "data: [DONE]\n\n",
    ]),
  );
  const lines: string[] = [];
  const engine = createAssistant(gateway(), {
    fetchImpl,
    log: { info: capture(lines), warn: capture(lines) },
  });
  assert.ok(engine);
  const deltas: string[] = [];
  const result = await engine.rewrite({
    profile,
    guide: { summary: "Lead with the light.", sources: ["https://x.invalid"] } as Guide & {
      summary: string;
      sources: string[];
    },
    prompt: "secret cabin",
    preset: "portrait",
    onDelta: (text) => deltas.push(text),
  });
  assert.equal(deltas.join(""), "A secret cabin at dusk, warm window light.");
  assert.deepEqual(
    [result.prompt, result.source, result.preset, result.model, result.referencesRead],
    ["A secret cabin at dusk, warm window light.", "assistant", "portrait", "cloud/auto", false],
  );
  const [{ body, authorization, url }] = calls;
  assert.equal(url, "http://bifrost.invalid:4000/v1/chat/completions");
  assert.equal(authorization, "Bearer fixture-key");
  assert.equal(body.stream, true);
  assert.match(
    body.messages[0].content,
    /Fixture Image[\s\S]*Lead with the light\.[\s\S]*Style: Portrait\. Direct attention to the subject's established face/,
  );
  assert.doesNotMatch(body.messages[0].content, /x\.invalid/, "no guide sources");
  // A restyle keeps the person's own descriptions, so a character doesn't drift between prompts.
  assert.match(body.messages[0].content, /Translate figurative visual shorthand/);
  assert.match(body.messages[0].content, /generation model cannot read the chat/);
  assert.match(
    body.messages[0].content,
    /Use section labels when the guide requires them, and omit preamble/,
  );
  assert.match(body.messages[0].content, /Keep words that describe the scene or its motion/);
  assert.match(
    body.messages[0].content,
    /If the person asks for realistic imperfections, use the requested traits/,
  );
  assert.match(body.messages[0].content, /including any supplied age and ethnicity/);
  assert.match(body.messages[0].content, /Do not infer age or ethnicity from appearance/);
  assert.equal(body.messages[1].content, "secret cabin");
  assert.match(lines[0], /^Prompt assistant rewrite with cloud\/auto in \d+ ms\b/);
  assert.doesNotMatch(lines.join("\n"), /secret/);
});

test("a gateway that does not stream hands over the whole reply; a guide may override a preset", async () => {
  const { fetchImpl, calls } = fakeGateway(() => json("<think>x</think>Short cabin."));
  const engine = createAssistant(gateway(), { fetchImpl, log: quiet });
  assert.ok(engine);
  const deltas: string[] = [];
  const result = await engine.rewrite({
    profile,
    guide: { summary: "S", presets: { concise: "House concise rule." } } as Guide & {
      summary: string;
    },
    prompt: "a cabin",
    preset: "concise",
    onDelta: (text) => deltas.push(text),
  });
  assert.deepEqual([deltas, result.prompt], [["Short cabin."], "Short cabin."]);
  assert.match(calls[0].body.messages[0].content, /\nStyle: House concise rule\.\n/);
});

test("chat streams reasoning_content and <think> blocks as thinking, apart from the reply", async () => {
  const reasoning = (text: string) =>
    `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: text } }] })}\n\n`;
  const { fetchImpl } = fakeGateway(() =>
    sse([reasoning("Consider "), reasoning("the light."), event("<think>Warm.</think>A cabin.")]),
  );
  const engine = createAssistant(gateway(), { fetchImpl, log: quiet });
  assert.ok(engine);
  const thinking: string[] = [];
  const shown: string[] = [];
  const reply = await engine.chat({
    model: "cloud/auto",
    messages: [],
    onThinking: (piece) => thinking.push(piece),
    onDelta: (piece) => shown.push(piece),
  });
  assert.equal(thinking.join(""), "Consider the light.\n\nWarm.");
  assert.equal(shown.join(""), "A cabin.");
  assert.deepEqual([reply.text, reply.thinking], ["A cabin.", "Consider the light.\n\nWarm."]);
  // Without streaming, both kinds come back with the reply.
  const whole = createAssistant(gateway(), {
    fetchImpl: fakeGateway(() =>
      Response.json({
        choices: [
          { message: { reasoning_content: "Plan.", content: "<think>More.</think>Done." } },
        ],
      }),
    ).fetchImpl,
    log: quiet,
  });
  assert.ok(whole);
  const answer = await whole.chat({ model: "cloud/auto", messages: [] });
  assert.deepEqual([answer.text, answer.thinking], ["Done.", "Plan.\n\nMore."]);
});

test("chat logs reported provider token counts for both JSON and a final usage-only stream event", async () => {
  const usage = {
    prompt_tokens: 2000,
    completion_tokens: 8,
    prompt_tokens_details: { cached_tokens: 1400, cached_write_tokens: 0 },
  };
  const response = {
    model: "served/model",
    choices: [{ message: { content: "Private." } }],
    usage,
  };
  const lines: string[] = [];
  const engine = createAssistant(gateway(), {
    fetchImpl: fakeGateway(({ stream }) =>
      stream
        ? sse([event("Private."), `data: ${JSON.stringify({ ...response, choices: [] })}\n\n`])
        : Response.json(response),
    ).fetchImpl,
    log: { info: capture(lines) },
  });
  assert.ok(engine);
  const request = { call: "rewrite", model: "cloud/auto", messages: [] };
  await engine.chat(request);
  await engine.chat({ ...request, onDelta() {} });
  assert.equal(lines.length, 2);
  for (const line of lines) {
    assert.match(line, /served\/model/);
    assert.match(line, /inputTokens=2000 outputTokens=8 cacheReadTokens=1400 cacheWriteTokens=0/);
    assert.doesNotMatch(line, /Private/);
  }
  assert.doesNotMatch(lines[0], /firstTextMs/);
  assert.match(lines[1], /firstTextMs=\d+/);
});

test("failures fall back to the original prompt with the reason, and a timeout aborts the call", async () => {
  const failing = [
    () => new Response("busy", { status: 503 }),
    () => {
      throw new TypeError("fetch failed");
    },
    () => json(""),
  ];
  const reasons = [];
  const warnings: string[] = [];
  for (const reply of failing) {
    const engine = createAssistant(gateway(), {
      fetchImpl: fakeGateway(reply).fetchImpl,
      log: { info: quiet.info, warn: capture(warnings) },
    });
    assert.ok(engine);
    const result = await engine.rewrite({ profile, prompt: "a cabin" });
    assert.deepEqual([result.prompt, result.source], ["a cabin", "fallback"]);
    assert.ok("reason" in result);
    reasons.push(result.reason);
  }
  assert.deepEqual(reasons, ["HTTP 503", "unreachable", "empty reply"]);
  assert.match(
    warnings[0],
    /^Prompt assistant rewrite with cloud\/auto failed after \d+ ms: HTTP 503$/,
  );
  const hanging = (_body: unknown, { signal }: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      assert.ok(signal);
      if (signal.aborted) reject(signal.reason);
      signal.addEventListener("abort", () => reject(signal.reason));
    });
  const slow = createAssistant(gateway(), {
    fetchImpl: fakeGateway(hanging).fetchImpl,
    log: quiet,
    timeoutMs: 30,
  });
  assert.ok(slow);
  const started = Date.now();
  const timedOut = await slow.rewrite({ profile, prompt: "a cabin", onDelta: () => {} });
  assert.ok("reason" in timedOut);
  assert.deepEqual([timedOut.source, timedOut.reason], ["fallback", "timeout"]);
  assert.ok(Date.now() - started < 2000);
  // A caller's own cancel is not a fallback: it throws.
  const controller = new AbortController();
  const pending = slow.rewrite({ profile, prompt: "a cabin", signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, /cancelled/);
});

test("a cloud outage moves text to the running local model for a while, logged once", async () => {
  let clock = 0;
  let cloudUp = false;
  const warnings: string[] = [];
  const { fetchImpl, calls } = fakeGateway(({ model }) =>
    model.startsWith("cloud/") && !cloudUp
      ? new Response("busy", { status: 503 })
      : json(`written by ${model}`),
  );
  const engine = createAssistant(gateway(), {
    fetchImpl,
    now: () => clock,
    log: { info: quiet.info, warn: capture(warnings) },
    localText: async () => ({ model: "local/standard", vision: true }),
  });
  assert.ok(engine);
  const rewrite = async () =>
    (
      await engine.rewrite({
        profile,
        prompt: "a cabin",
        writer: defaultWriter({ uncensored: false }),
      })
    ).prompt;
  assert.equal(await rewrite(), "written by local/standard");
  assert.equal(await engine.model("rewrite"), "local/standard");
  assert.equal(await rewrite(), "written by local/standard");
  assert.equal(warnings.filter((line) => /cloud model is out/.test(line)).length, 1);
  assert.match(warnings.at(-1) ?? "", /out \(HTTP 503\); using local\/standard for 2 minutes$/);
  clock += 3 * 60_000;
  assert.equal(await engine.model("rewrite"), "cloud/auto");
  cloudUp = true;
  assert.equal(await rewrite(), "written by cloud/auto");
  assert.deepEqual(
    calls.map((call) => call.body.model),
    ["cloud/auto", "local/standard", "local/standard", "cloud/auto"],
  );
});

test("a cloud outage never swaps a censored request for an uncensored local model", async () => {
  const engine = createAssistant(gateway(), {
    fetchImpl: fakeGateway(() => new Response("busy", { status: 429 })).fetchImpl,
    log: quiet,
    localText: async () => ({ model: "local/qwen3.8-27b-iq4r", vision: false }),
  });
  assert.ok(engine);
  const result = await engine.rewrite({ profile, prompt: "a cabin" });
  assert.deepEqual([result.source, "reason" in result && result.reason], ["fallback", "HTTP 429"]);
  const dream = defaultWriter({ uncensored: false, censoredOnly: true });
  assert.equal(await engine.model("dream", false, dream), "cloud/auto");
  assert.equal(
    await engine.model("rewrite", false, defaultWriter({ uncensored: false })),
    "local/qwen3.8-27b-iq4r",
  );
});

test("references go to a vision model as image parts; a text-only model gets none and says so", async () => {
  const references = [
    { mime: "image/jpeg", data: "AAAA" },
    { mime: "image/png", data: "BBBB" },
  ];
  const seen = fakeGateway(() => json("A cabin like the reference."));
  const vision = createAssistant(gateway(), {
    fetchImpl: seen.fetchImpl,
    log: quiet,
    localText: async () => ({ model: "local/auto", vision: true }),
  });
  assert.ok(vision);
  const read = await vision.rewrite({ profile, prompt: "a cabin", references });
  assert.equal(read.referencesRead, true);
  const content = seen.calls[0].body.messages[1].content as ContentPart[];
  assert.deepEqual(
    content.map((part: { type: string }) => part.type),
    ["text", "image_url", "image_url"],
  );
  assert.equal(content[1].image_url.url, "data:image/jpeg;base64,AAAA");
  assert.match(seen.calls[0].body.messages[0].content, /2 reference images are attached: describe/);
  // A local text model without `vision: true` is text-only.
  const text = fakeGateway(() => json("A cabin."));
  const blind = createAssistant(gateway({ STUDIO_DEFAULT_TEXT_PROFILE: "local/auto" }), {
    fetchImpl: text.fetchImpl,
    log: quiet,
    localText: async () => ({ model: "local/auto", vision: false }),
  });
  assert.ok(blind);
  const unread = await blind.rewrite({
    profile,
    prompt: "a cabin",
    references,
    writer: defaultWriter({ uncensored: false }),
  });
  assert.equal(unread.referencesRead, false);
  assert.equal(typeof text.calls[0].body.messages[1].content, "string");
  assert.match(text.calls[0].body.messages[0].content, /not shown to you/);
  assert.deepEqual(
    await createAssistant(gateway(), { fetchImpl: text.fetchImpl, log: quiet })!.listModels(),
    ["cloud/auto", "cloud/vision", "local/auto"],
  );
});

test("FLUX.3 Enhance uses the maker's upsampler prompt verbatim", async () => {
  const seen = fakeGateway(() => json("Full-color outdoor photograph of a cabin."));
  const engine = createAssistant(gateway(), {
    fetchImpl: seen.fetchImpl,
    log: quiet,
    localText: async () => ({ model: "local/auto", vision: true }),
  });
  assert.ok(engine);
  await engine.rewrite({
    profile: { ...profile, family: "flux3" },
    prompt: "a cabin",
    preset: "enhance",
  });
  assert.equal(seen.calls[0].body.messages[0].content, flux3Upsampler.text);
  assert.equal(seen.calls[0].body.messages[1].content, "a cabin");
  await engine.rewrite({
    profile: { ...profile, family: "flux3" },
    prompt: "make it red",
    preset: "enhance",
    references: [{ mime: "image/jpeg", data: "AAAA" }],
  });
  assert.equal(seen.calls[1].body.messages[0].content, flux3Upsampler.edit);
  assert.match(
    (seen.calls[1].body.messages[1].content as ContentPart[])[0].text,
    /^Reference images follow in order[\s\S]*User request: make it red/,
  );
  // Other presets keep Studio's own instructions.
  await engine.rewrite({
    profile: { ...profile, family: "flux3" },
    prompt: "a cabin",
    preset: "cinematic",
  });
  assert.match(seen.calls[2].body.messages[0].content, /Style: Cinematic/);
  assert.equal(seen.calls[0].body.model, "cloud/auto", "the writer stands in until it's served");
});

test("FLUX.3 Enhance runs on BFL's upsampler once the gateway lists it", async () => {
  const seen = fakeGateway(() => json("Full-color outdoor photograph of a cabin."), {
    models: ["cloud/auto", "local/auto", "local/flux-pup"],
  });
  const engine = createAssistant(gateway(), {
    fetchImpl: seen.fetchImpl,
    log: quiet,
    localText: async () => ({ model: "local/auto", vision: false }),
  });
  assert.ok(engine);
  const flux3 = { ...profile, family: "flux3" };
  const edit = await engine.rewrite({
    profile: flux3,
    prompt: "make it red",
    preset: "enhance",
    likedExamples: () => assert.fail("FLUX.3 Enhance does not use examples"),
    references: [{ mime: "image/jpeg", data: "AAAA" }],
  });
  assert.equal(edit.model, "local/flux-pup");
  assert.equal(edit.referencesRead, true);
  assert.equal(seen.calls[0].body.temperature, 0);
  assert.equal(seen.calls[0].body.messages[0].content, flux3Upsampler.edit);
  await engine.rewrite({ profile: flux3, prompt: "a cabin", preset: "cinematic" });
  assert.equal(seen.calls[1].body.model, "cloud/auto");
});

test("Uncensored runs on the assistant model", async () => {
  const seen = fakeGateway(() => json("A sultry scene."));
  const environment = gateway();
  const live = createAssistant(environment, { fetchImpl: seen.fetchImpl, log: quiet });
  assert.ok(live);
  environment.STUDIO_ASSISTANT_UNCENSORED_CLOUD_MODEL = "cloud/vision";
  const result = await live.rewrite({
    profile,
    prompt: "a couple",
    preset: "uncensored",
    explicit: true,
  });
  assert.equal(result.model, "cloud/vision", "a changed setting applies at once");
  assert.equal(seen.calls.at(-1)!.body.model, "cloud/vision");
  await assert.rejects(live.rewrite({ profile, prompt: "x", preset: "nope" }), /known preset/);
});

test("Custom follows its instruction, and only Uncensored Models lift the explicit limit", async () => {
  const seen = fakeGateway(() => json("A cabin in summer."));
  const engine = createAssistant(gateway(), { fetchImpl: seen.fetchImpl, log: quiet });
  assert.ok(engine);
  await assert.rejects(
    engine.rewrite({ profile, prompt: "a cabin", preset: "custom", instruction: "  " }),
    /how the prompt should change/,
  );
  await engine.rewrite({
    profile,
    prompt: "a cabin",
    preset: "custom",
    instruction: `make it summer${"!".repeat(600)}`,
  });
  const system = seen.calls.at(-1)!.body.messages[0].content;
  assert.match(
    system,
    /Style: Custom[^\n]*\nInstruction: "make it summer!+"\nDon't make it any more sexual/,
  );
  assert.equal(/Instruction: "(.*)"/.exec(system)![1].length, 500, "the instruction is cut to 500");
  await engine.rewrite({
    profile,
    prompt: "a cabin",
    preset: "custom",
    instruction: "make it summer",
    explicit: true,
  });
  assert.match(
    seen.calls.at(-1)!.body.messages[0].content,
    /"make it summer"\nExplicit content is allowed/,
  );
});

test("negatives: none when the guide says so, written otherwise, the guide default as fallback", async () => {
  const seen = fakeGateway(() => json("Negative: blurry, extra fingers"));
  const engine = createAssistant(gateway(), { fetchImpl: seen.fetchImpl, log: quiet });
  assert.ok(engine);
  assert.deepEqual(
    await engine.negative({
      profile,
      guide: {
        negative: { effect: "none" } as NonNullable<Guide["negative"]> & { effect: string },
      },
      prompt: "a cabin",
    }),
    { negative: null, unused: true, source: "guide" },
  );
  assert.equal(
    (
      await engine.negative({
        profile: { ...profile, capabilities: { negativePrompt: false } },
        prompt: "a cabin",
      })
    ).unused,
    true,
  );
  assert.equal(seen.calls.length, 0);
  const written = await engine.negative({
    profile,
    guide: {
      negative: { effect: "recommended", default: "lowres" } as NonNullable<Guide["negative"]> & {
        effect: string;
      },
    },
    prompt: "a cabin",
    cfg: 4,
  });
  assert.deepEqual([written.negative, written.source], ["blurry, extra fingers", "assistant"]);
  const down = createAssistant(gateway(), {
    fetchImpl: fakeGateway(() => new Response("", { status: 500 })).fetchImpl,
    log: quiet,
  });
  assert.ok(down);
  const fallback = await down.negative({
    profile,
    guide: {
      negative: { effect: "recommended", default: "lowres, watermark" } as NonNullable<
        Guide["negative"]
      > & { effect: string },
    },
    prompt: "a cabin",
    cfg: 4,
  });
  assert.deepEqual([fallback.negative, fallback.source], ["lowres, watermark", "fallback"]);
});

const library = [
  {
    name: "cabin-style.safetensors",
    info: {
      title: "Cosy Cabin",
      families: ["krea2"],
      triggers: ["cabincore"],
      tags: ["wooden cabin", "snow"],
      strengthRange: { min: 0, max: 1.5, step: 0.05, default: 0.8 },
    },
  },
  {
    name: "neon.safetensors",
    info: {
      title: "Neon City",
      families: ["krea2"],
      triggers: ["neonx"],
      description: "Cyberpunk streets",
    },
  },
  { name: "flux-cabin.safetensors", info: { title: "Cabin", families: ["flux1"] } },
  {
    name: "speed.safetensors",
    info: { title: "Cabin Turbo", families: ["krea2"], role: "acceleration" },
  },
];

test("Video LoRA exploration requires a verified target and a relevant, allowed effect", () => {
  const family = "minimax_h3";
  const video = { id: "h3-quality", family };
  const motion = (name: string, info: LoraInfo) => ({
    name,
    info: { families: [family], ...info },
  });
  assert.deepEqual(
    matchVideoLoras({
      profile: video,
      prompt: "Light snow blows past a runner on the coast",
      avoid: "No snowflakes on the lens or handheld camera",
      loras: [
        motion("coastal", { title: "Coastal", tags: ["coast"] }),
        motion("snow", { title: "Snow", tags: ["snowflakes"] }),
        motion("weak", { title: "Glisten", description: "A rush of light" }),
        motion("slider", { title: "Light Slider", type: "slider" }),
        motion("concept", { title: "Coastal Runner", type: "concept" }),
        motion("unverified", { title: "Coast Runner", families: [] }),
        motion("fast-only", {
          title: "Coast Runner",
          compatibility: { profileIds: ["h3-fast"], unlisted: "other" },
        }),
      ],
    }),
    ["coastal"],
  );
});

test("LoRA matching pre-filters by family, role and words, then ranks with the model within the candidates", async () => {
  const candidates = preFilterLoras({
    profile,
    prompt: "a wooden cabin in the snow",
    loras: library,
  });
  assert.deepEqual(
    candidates.map((item) => item.name),
    ["cabin-style.safetensors"],
    "no other family, no acceleration file, no unrelated LoRA",
  );
  const seen = fakeGateway(() =>
    json(
      '```json\n{"loras": [{"name": "invented.safetensors"}, {"name": "cabin-style.safetensors", "strength": 9, "reason": "Snowy cabins"}]}\n```',
    ),
  );
  const engine = createAssistant(gateway(), { fetchImpl: seen.fetchImpl, log: quiet });
  assert.ok(engine);
  const result = await engine.matchLoras({
    profile,
    prompt: "a wooden cabin in the snow",
    loras: library,
  });
  assert.deepEqual(result.loras, [
    {
      name: "cabin-style.safetensors",
      title: "Cosy Cabin",
      strength: 1.5,
      triggers: ["cabincore"],
      reason: "Snowy cabins",
    },
  ]);
  assert.match(
    seen.calls[0].body.messages[0].content,
    /Candidates: \[\{"name":"cabin-style\.safetensors"/,
  );
  // Nothing to choose from: no call at all.
  assert.deepEqual(await engine.matchLoras({ profile, prompt: "a jellyfish", loras: library }), {
    loras: [],
    source: "prefilter",
    reason: "No LoRA catalogue keywords match this prompt for the selected model.",
  });
  assert.deepEqual(await engine.matchLoras({ profile, prompt: "a jellyfish", loras: [] }), {
    loras: [],
    source: "prefilter",
    reason: "No LoRAs are available for the selected model.",
  });
  assert.equal(seen.calls.length, 1);
  // Without a usable reply, the pre-filter's best, at the publisher's default strength.
  const down = createAssistant(gateway(), {
    fetchImpl: fakeGateway(() => json("no idea")).fetchImpl,
    log: quiet,
  });
  assert.ok(down);
  const fallback = await down.matchLoras({
    profile,
    prompt: "neon cabin",
    loras: library,
    liked: ["neon.safetensors"],
  });
  assert.equal(fallback.source, "prefilter");
  assert.deepEqual(
    fallback.loras.map((item) => [item.name, item.strength]),
    [
      ["neon.safetensors", 1],
      ["cabin-style.safetensors", 0.8],
    ],
    "a liked LoRA ranks first",
  );
});

test("LoRA suggestions require shot evidence for sliders and concepts, and a nonzero slider strength", async () => {
  const loras = [
    {
      name: "eyelid.safetensors",
      info: {
        type: "slider",
        title: "Eyelid Shape",
        tags: ["eyes"],
        strengthRange: { min: -1, max: 1, default: 0 },
      },
    },
    { name: "catchlight_slider.safetensors", info: { tags: ["eyes"] } },
    { name: "freckles.safetensors", info: { type: "slider", tags: ["coat"] } },
    { name: "face.safetensors", info: { type: "slider", tags: ["eyes"] } },
    { name: "buttons.safetensors", info: { type: "slider", tags: ["coat"] } },
    { name: "bust.safetensors", info: { type: "concept", tags: ["portrait"] } },
    { name: "coatcut.safetensors", info: { type: "concept", tags: ["coat"] } },
  ];
  const seen = fakeGateway(() =>
    json(
      JSON.stringify({
        loras: [
          { name: "eyelid.safetensors", strength: -0.5, evidence: "Both eyes clearly visible" },
          { name: "catchlight_slider.safetensors", strength: 0.5 },
          { name: "freckles.safetensors", strength: 0.5, evidence: "bare shoulders" },
          { name: "face.safetensors", strength: 0, evidence: "Both eyes clearly visible" },
          { name: "buttons.safetensors", strength: 0.5, evidence: "a coat" },
          { name: "bust.safetensors", strength: 0.8 },
          // A concept's evidence may use its own words, unlike a slider's.
          { name: "coatcut.safetensors", strength: 0.8, evidence: "a coat" },
        ],
      }),
    ),
  );
  const engine = createAssistant(gateway(), { fetchImpl: seen.fetchImpl, log: quiet });
  assert.ok(engine);
  const options = {
    profile,
    prompt: "Close portrait with both eyes clearly visible, wearing a coat.",
    negative: "glasses",
    loras,
  };
  const result = await engine.matchLoras(options);
  assert.deepEqual(
    result.loras.map(({ name }) => name),
    ["eyelid.safetensors", "coatcut.safetensors"],
  );
  const [system, user] = seen.calls[0].body.messages;
  assert.match(system.content, /the target is covered, hidden, out of frame/);
  assert.match(system.content, /Sliders and concepts change one target/);
  assert.match(system.content, /"title":"Catchlight Slider","type":"slider"/);
  assert.match(user.content as string, /Negative prompt: glasses/);

  const down = createAssistant(gateway(), {
    fetchImpl: fakeGateway(() => json("unavailable")).fetchImpl,
    log: quiet,
  });
  assert.ok(down);
  const fallback = await down.matchLoras(options);
  assert.equal(fallback.source, "prefilter");
  assert.deepEqual(fallback.loras, []);
});

test("describe reads an image, writes from a hint without one, and is unavailable otherwise", async () => {
  const reply = json(
    '{"prompt": "A red barn at noon.", "negative": "blurry", "profile": "custom:fixture", "loras": ["cabin-style.safetensors", "made-up"]}',
  );
  const seen = fakeGateway(() => reply.clone());
  const engine = createAssistant(gateway(), { fetchImpl: seen.fetchImpl, log: quiet });
  assert.ok(engine);
  const read = await engine.describe({
    images: [{ mime: "image/png", data: "AAAA" }],
    profiles: [profile],
    loras: library,
  });
  assert.deepEqual(
    [read.available, read.vision, read.prompt, read.negative, read.profileId, read.loras],
    [true, true, "A red barn at noon.", "blurry", "custom:fixture", ["cabin-style.safetensors"]],
  );
  assert.equal((seen.calls[0].body.messages[1].content as ContentPart[])[1].type, "image_url");
  assert.deepEqual(await engine.describe({}), {
    available: false,
    vision: false,
    model: "cloud/auto",
    reason: "Add an image to describe.",
  });
  const hinted = await engine.describe({ hint: "red-barn-noon.png" });
  assert.deepEqual(
    [hinted.available, hinted.vision, hinted.prompt],
    [true, false, "A red barn at noon."],
  );
});

test("caption sends the image and reads the description and tags, or plain text without them", async () => {
  const tags = [
    "Red Barn",
    "noon",
    "noon",
    3,
    " field ",
    ...Array.from({ length: 20 }, (_, i) => `t${i}`),
  ];
  const seen = fakeGateway(() =>
    json(
      "```json\n" +
        JSON.stringify({ text: `  A red barn\nat noon. ${"x".repeat(700)}`, tags }) +
        "\n```",
    ),
  );
  const engine = createAssistant(gateway(), { fetchImpl: seen.fetchImpl, log: quiet });
  assert.ok(engine);
  const reply = await engine.caption({
    image: { mime: "image/jpeg", data: "AAAA" },
    prompt: "Old red barn beside a field",
  });
  assert.equal(reply.model, "cloud/auto");
  assert.equal(reply.text.length, 600);
  assert.match(reply.text, /^A red barn at noon\. x/);
  assert.equal(reply.tags.length, 15);
  assert.deepEqual(reply.tags.slice(0, 4), ["red barn", "noon", "field", "t0"]);
  const [system, user] = seen.calls[0].body.messages;
  assert.match(system.content, /apparent age range.*legible text, quoted exactly.*"tags"/s);
  assert.match(
    (user.content as ContentPart[])[0].text,
    /only to help name details you can see.*Old red barn/s,
  );
  assert.equal((user.content as ContentPart[])[1].type, "image_url");

  const plain = fakeGateway(() => json("  A red barn\nat noon."));
  const fallback = createAssistant(gateway(), { fetchImpl: plain.fetchImpl, log: quiet });
  assert.ok(fallback);
  assert.deepEqual(await fallback.caption({ image: { mime: "image/jpeg", data: "AAAA" } }), {
    text: "A red barn at noon.",
    tags: [],
    model: "cloud/auto",
  });
});

test("enrich reads the image once for each task asked and keeps only usable answers", async () => {
  const seen = fakeGateway(() =>
    json(
      JSON.stringify({
        caption: { text: "A red barn at noon.", tags: ["Barn"] },
        title: "Red Barn at Noon",
        review: { score: 3, miss: "no sea" },
        prompt: { prompt: "" },
        steps: { motion: [{ label: "Open the Door", request: "The barn door opens." }] },
      }),
    ),
  );
  const engine = createAssistant(gateway(), { fetchImpl: seen.fetchImpl, log: quiet });
  assert.ok(engine);
  const reply = await engine.enrich({
    image: { mime: "image/jpeg", data: "AAAA" },
    prompt: "Old red barn beside a field",
    caption: true,
    title: true,
    brief: "Subjects: the sea",
    describe: true,
    steps: {
      instructions: "Suggest motion starting from the image.",
      context: "Start at the red barn.",
      shape: '{"motion": [{"label": "...", "request": "..."}]}',
    },
  });
  assert.deepEqual(reply, {
    model: "cloud/auto",
    caption: { text: "A red barn at noon.", tags: ["barn"] },
    title: "Red Barn at Noon",
    review: { score: 3, miss: "no sea" },
    steps: { motion: [{ label: "Open the Door", request: "The barn door opens." }] },
  });
  assert.equal(seen.calls.length, 1);
  assert.deepEqual(seen.calls[0].body.response_format, { type: "json_object" });
  const [system, user] = seen.calls[0].body.messages;
  assert.match(system.content, /Task "caption":\n.*apparent age range/s);
  assert.match(system.content, /Task "title":[\s\S]*?name what is visible\./);
  assert.match(system.content, /Task "review":/);
  assert.match(system.content, /Task "prompt":/);
  assert.match(system.content, /Task "steps":\nSuggest motion starting from the image\./);
  assert.match(system.content, /"steps": \{"motion": \[\{"label":/);
  assert.match(system.content, /"caption": \{"text".*"review": \{"score"/s);
  assert.match(
    (user.content as ContentPart[])[0].text,
    /Prompt: Old red barn.*Brief:\nSubjects: the sea/s,
  );
  assert.match((user.content as ContentPart[])[0].text, /For the steps:\nStart at the red barn\./);
  assert.deepEqual(
    (user.content as ContentPart[]).map(({ type }: { type: string }) => type),
    ["text", "image_url"],
  );

  const unusable = fakeGateway(() => json("{}"));
  await assert.rejects(
    createAssistant(gateway(), { fetchImpl: unusable.fetchImpl, log: quiet })!.enrich({
      image: { mime: "image/jpeg", data: "AAAA" },
      caption: true,
    }),
    /unusable reply/,
  );
});

test("idle work's captions run two at a time", async () => {
  let open = 0;
  let most = 0;
  const seen = fakeGateway(async () => {
    most = Math.max(most, (open += 1));
    await new Promise((resolve) => setTimeout(resolve, 5));
    open -= 1;
    return json("A red barn.");
  });
  const engine = createAssistant(gateway(), { fetchImpl: seen.fetchImpl, log: quiet });
  assert.ok(engine);
  const image = { mime: "image/jpeg", data: "AAAA" };
  await Promise.all(Array.from({ length: 5 }, () => engine.caption({ image })));
  assert.equal(seen.calls.length, 5);
  assert.equal(most, 2);
});

test("character describes a person's image as one short phrase of lasting details", async () => {
  const seen = fakeGateway(() => json('  "Red-haired woman, green cloak,\nscar over left eye."'));
  const engine = createAssistant(gateway(), { fetchImpl: seen.fetchImpl, log: quiet });
  assert.ok(engine);
  assert.deepEqual(await engine.character({ image: { mime: "image/jpeg", data: "AAAA" } }), {
    description: "Red-haired woman, green cloak, scar over left eye",
    model: "cloud/auto",
  });
  const [system, user] = seen.calls[0].body.messages;
  assert.match(system.content, /lasting look.*Leave out clothing, the setting, pose/s);
  assert.equal((user.content as ContentPart[])[1].type, "image_url");
  assert.equal(seen.calls[0].body.reasoning_effort, "none");
});

test("nameIdeas offers distinct names from a person's images, unlike those already shown", async () => {
  const seen = fakeGateway(() =>
    json('{"options":["Mara","\\"Mara\\"","Wren.","",' + '"Ash","Ivy","Rook","Sloane"]}'),
  );
  const engine = createAssistant(gateway(), { fetchImpl: seen.fetchImpl, log: quiet });
  assert.ok(engine);
  const image = { mime: "image/jpeg", data: "AAAA" };
  assert.deepEqual(
    await engine.nameIdeas({
      images: [image, image],
      avoid: ["Juno"],
    }),
    { options: ["Mara", "Wren", "Ash", "Ivy", "Rook", "Sloane"], model: "cloud/auto" },
  );
  const [system, user] = seen.calls[0].body.messages;
  assert.match(system.content, /10 useful, distinct names.*never a real person's name/s);
  assert.match(system.content, /same reference, not alternative appearances/);
  assert.match(system.content, /not synonyms or near-duplicates/);
  assert.match((user.content as ContentPart[])[0].text, /Juno/s);
  assert.equal(
    (user.content as ContentPart[]).filter((part: { type: string }) => part.type === "image_url")
      .length,
    2,
  );
});

test("name ideas offer up to ten suggestions, while a custom request returns one result", async () => {
  for (const request of ["", "make it shorter"]) {
    const seen = fakeGateway(() =>
      json(
        JSON.stringify({
          options: ["Wind", "Wind", "Rain", "Fog", "Snow", "Cloud", "Sun", "Moon", "Stars"].concat([
            "Dawn",
            "Dusk",
            "Hail",
          ]),
        }),
      ),
    );
    const engine = createAssistant(gateway(), { fetchImpl: seen.fetchImpl, log: quiet });
    assert.ok(engine);
    const result = await engine.nameIdeas({ images: [], request });
    assert.equal(result.options.length, request ? 1 : 10);
    assert.match(
      seen.calls[0].body.messages[0].content,
      request ? /1 useful, distinct/ : /10 useful, distinct/,
    );
  }
});

test("title summarises the prompt in a few words, with reasoning off", async () => {
  const seen = fakeGateway(() =>
    json('<think>A barn, so…</think>Title: "Red Barn at Golden Hour Over Wheat Fields".'),
  );
  const engine = createAssistant(gateway(), { fetchImpl: seen.fetchImpl, log: quiet });
  assert.ok(engine);
  assert.deepEqual(await engine.title({ prompt: "a red barn, golden hour, wheat" }), {
    title: "Red Barn at Golden Hour",
    model: "cloud/auto",
  });
  assert.equal(seen.calls[0].body.reasoning_effort, "none");
  assert.equal(seen.calls[0].body.messages[1].content, "a red barn, golden hour, wheat");
  const empty = createAssistant(gateway(), {
    fetchImpl: fakeGateway(() => json("<think>…</think>")).fetchImpl,
    log: quiet,
  });
  assert.ok(empty);
  await assert.rejects(empty.title({ prompt: "a barn" }), /empty reply/);
});

test("chat turns reasoning off for structured calls", async () => {
  const seen = fakeGateway(() => json("Fine."));
  const engine = createAssistant(gateway(), { fetchImpl: seen.fetchImpl, log: quiet });
  assert.ok(engine);
  const effort = async (call: string) => {
    await engine.chat({ model: await engine.model(call), call, messages: [] });
    return seen.calls.at(-1)!.body.reasoning_effort;
  };
  assert.deepEqual([await effort("describe"), await effort("rewrite")], ["none", undefined]);
});

test("chat reports token usage when reasoning uses the entire reply budget", async () => {
  const seen = fakeGateway(() =>
    Response.json({
      model: "served/model",
      choices: [
        {
          message: { content: "", reasoning_content: "Private reasoning." },
          finish_reason: "length",
        },
      ],
      usage: {
        prompt_tokens: 1280,
        completion_tokens: 3000,
        completion_tokens_details: { reasoning_tokens: 3000 },
        prompt_tokens_details: { cached_tokens: 512 },
      },
    }),
  );
  const warnings: string[] = [];
  const engine = createAssistant(gateway(), {
    fetchImpl: seen.fetchImpl,
    log: { warn: capture(warnings) },
  });
  assert.ok(engine);
  await assert.rejects(
    engine.chat({ call: "animate", model: "cloud/auto", messages: [] }),
    /reply cut off at the token limit/,
  );
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /served\/model/);
  assert.match(
    warnings[0],
    /inputTokens=1280 outputTokens=3000 reasoningTokens=3000 cacheReadTokens=512/,
  );
  assert.doesNotMatch(warnings[0], /Private reasoning/);
});

test("guide drafts keep only the pack schema; profile drafts keep the template graph and mark unknown uncensored", async () => {
  assert.equal(validDraftGuide({ rules: ["x"] }), null);
  assert.deepEqual(
    validDraftGuide({
      name: "New",
      summary: " Lead with light. ",
      rules: ["R", 3],
      sampling: { steps: 30, nested: {} },
      negative: { effect: "none", default: "x" } as NonNullable<Guide["negative"]> & {
        effect: string;
      },
      extra: true,
    }),
    {
      name: "New",
      summary: "Lead with light.",
      patterns: [],
      rules: ["R"],
      sampling: { steps: 30 },
      pitfalls: [],
      negative: { effect: "none" } as NonNullable<Guide["negative"]> & { effect: string },
    },
  );
  const engine = createAssistant(gateway(), {
    fetchImpl: fakeGateway(() => json('{"summary": "Write prose.", "rules": ["Keep it literal."]}'))
      .fetchImpl,
    log: quiet,
  });
  assert.ok(engine);
  const drafted = await engine.draftGuide({ profile, sourceText: "Model card text" });
  assert.deepEqual([drafted.guide.summary, drafted.aiDrafted], ["Write prose.", true]);
  const template = {
    studio: {
      id: "krea2-template",
      name: "Template",
      kind: "image",
      defaults: { model: "old.safetensors", steps: 8 },
      controls: { prompt: { node: "2", input: "text" } },
    },
    graph: {
      1: { class_type: "UNETLoader", inputs: { unet_name: "old.safetensors" } },
      2: { class_type: "CLIPTextEncode", inputs: { text: "" } },
    },
  };
  const pure = draftedProfile({
    id: "new-model",
    template,
    modelFile: "new.safetensors",
    recommended: { steps: 28, cfg: 3.5, sampler: "euler; rm -rf" },
  });
  assert.deepEqual(
    [
      pure.studio.id,
      pure.studio.defaults!.model,
      pure.studio.defaults!.steps,
      pure.studio.defaults!.cfg,
      pure.studio.defaults!.sampler,
      pure.studio.uncensored,
      pure.graph![1].inputs.unet_name,
    ],
    ["new-model", "new.safetensors", 28, 3.5, undefined, true, "new.safetensors"],
  );
  assert.equal(template.graph[1].inputs.unet_name, "old.safetensors", "the template is untouched");
  const fromPage = createAssistant(gateway(), {
    fetchImpl: fakeGateway(() =>
      json('{"name": "New Model", "uncensored": false, "steps": 30, "sampler": "dpmpp_2m"}'),
    ).fetchImpl,
    log: quiet,
  });
  assert.ok(fromPage);
  const read = await fromPage.draftProfile({
    id: "new-model",
    template,
    modelFile: "new.safetensors",
    sourceText: "Recommended: 30 steps, DPM++ 2M",
  });
  assert.deepEqual(
    [
      read.profile.studio.name,
      read.profile.studio.uncensored,
      read.profile.studio.defaults!.steps,
      read.profile.studio.defaults!.sampler,
      read.aiDrafted,
      read.source,
    ],
    ["New Model", false, 30, "dpmpp_2m", true, "assistant"],
  );
});
