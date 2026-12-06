import assert from "node:assert/strict";
import test from "node:test";

import { temporaryFolder } from "../fixtures/temporary.ts";

// Isolated from the real data folder, with a synthetic Uncensored theme for the restricted-theme
// cases below: the live deployment's own uncensored wording is not test data.
process.env.STUDIO_DATA_DIR = temporaryFolder("studio-prompt-animate-");
const { createAssistant } = await import("./assistant.ts");
const { seedUncensoredStyles } = await import("../fixtures/uncensored-styles.ts");
const { loadMcpPrompting } = await import("../mcp/prompting.ts");
const {
  animateClip,
  animateInstructions,
  animateRequest,
  clipName,
  maxModifiers,
  writeAnimatePrompt,
} = await import("./prompt-animate.ts");
const { createPromptStage, writingIssue, writingRequest } = await import("./prompt-stage.ts");

seedUncensoredStyles(process.env.STUDIO_DATA_DIR);

type Assistant = NonNullable<ReturnType<typeof createAssistant>>;
type ChatOptions = Parameters<Assistant["chat"]>[0];
type ChatMessage = NonNullable<ChatOptions["messages"]>[number];
type StageOptions = Parameters<typeof createPromptStage>[0];
type StageJob = Parameters<ReturnType<typeof createPromptStage>>[0];
type MotionOptions = Parameters<typeof animateInstructions>[0];
type MotionProfile = MotionOptions["profile"];
type FixtureMotionOptions = Omit<MotionOptions, "profile" | "writing" | "guide"> & {
  guide?: MotionOptions["guide"];
  profile: Partial<MotionProfile>;
  writing: Partial<MotionOptions["writing"]>;
};
type AnimateOptions = Parameters<typeof writeAnimatePrompt>[0];
type FixtureEngine = Pick<Assistant, "model" | "supportsVision"> & {
  chat: (options: ChatOptions) => Promise<{ text: string; thinking?: string }>;
};
const instructions = (options: FixtureMotionOptions) =>
  animateInstructions(options as MotionOptions);
const write = (
  options: Omit<AnimateOptions, keyof FixtureMotionOptions | "engine"> &
    FixtureMotionOptions & { engine: FixtureEngine },
) => writeAnimatePrompt(options as AnimateOptions);
const clip = (input: Parameters<typeof animateClip>[0], profile: Partial<MotionProfile>) =>
  animateClip(input, profile as MotionProfile);

const fixtureStage = (
  options: Omit<StageOptions, "engine" | "profiles" | "dream" | "setPrompts" | "resultItem"> & {
    engine: FixtureEngine;
    profiles: () => Promise<object[]>;
    dream?: () => { text: () => unknown; allowsUncensored: () => boolean };
    resultItem?: (ownerId: string, id: string) => object | undefined;
  },
) => createPromptStage(options as unknown as StageOptions);

// The three shapes Animate writes for, each with its mode's format rule from the merged guide.
const shapes = {
  wrapped: {
    profile: { id: "custom:video-h3-first-frame-fast-comfyui", family: "minimax-h3" },
    guide: { mode: { id: "keyframe", rules: ["Enter only the body of the description."] } },
  },
  sections: {
    profile: { id: "custom:video-h3-reference-fast-comfyui", family: "minimax_h3" },
    guide: {
      mode: {
        id: "optional-reference",
        rules: ["With an attached image, enter all six sections."],
      },
    },
  },
  grok: {
    profile: { id: "custom:video-grok-imagine-cloud", family: "grok" },
    guide: { mode: { id: "video", rules: ["Write one detailed paragraph."] } },
  },
  ltx: {
    profile: { id: "custom:video-ltx-2.5-distilled-fast", family: "ltx2" },
    guide: loadMcpPrompting()({
      prompting: { mode: { id: "first-frame", rules: ["Describe action with ambient sound."] } },
    }),
  },
};

test("each profile shape gets its guide's format, with sound where supported", () => {
  const writing = { theme: "action", source: "A skater" };
  for (const { profile, guide } of Object.values(shapes)) {
    const system = instructions({ profile, guide, writing, clip: { seconds: 8 } });
    const mode = guide?.mode as { rules: string[] } | undefined;
    assert.ok(mode && system.includes(mode.rules[0]), profile.id);
    assert.match(system, /makes sound with the picture/, profile.id);
    assert.match(system, /only 8 seconds long: write for exactly that time/, profile.id);
    assert.match(system, /Preserve requested dialogue/, profile.id);
    assert.match(system, /Preserve requested wording, language and accent/, profile.id);
    assert.match(system, /carry forward their spoken language and voice/, profile.id);
    assert.match(system, /Honor requested silence/, profile.id);
    assert.match(system, /speech to at most about 20 words/, profile.id);
  }
  const silent = instructions({
    profile: { id: "video:wan", family: "wan22" },
    writing,
    clip: { seconds: 5, fps: 16 },
  });
  assert.match(silent, /makes no sound/);
  assert.doesNotMatch(silent, /language and accent/);
  assert.doesNotMatch(silent, /dialogue with who says it/);
  assert.match(silent, /only 5 seconds long at 16 fps/);
  assert.match(silent, /At 16 fps fast motion judders/);
  assert.match(silent, /never add subjects or objects/);
  assert.match(silent, /Don't make it any more sexual/);
  assert.match(silent, /Keep identity, face, body, outfit, setting, style, light and mood/);
  assert.match(silent, /The frame defines the opening pose, arrangement and visible details/);
  assert.match(silent, /Name any requested details where they matter to the movement/);
  assert.match(silent, /Name any requested camera behavior/);
  assert.match(silent, /Use American English spelling for English prompt text/);
  assert.match(silent, /The video model receives the opening image/);
  const extend = instructions({ ...shapes.grok, writing: { ...writing, extend: true } });
  assert.match(extend, /Don't replay its action: escalate it or turn it/);
  assert.match(extend, /two or three connected beats/);
  assert.doesNotMatch(extend, /judders/);
  assert.equal(
    (writingRequest({ kind: "animate", theme: "action", extend: true }) as { extend?: boolean })
      .extend,
    true,
  );
});

test("each theme asks for its own motion and camera", () => {
  const theme = (name: string) =>
    instructions({ ...shapes.grok, writing: { theme: name } }).split("Theme: ")[1];
  assert.match(
    theme("cinematic"),
    /one camera move this frame earns.*a reason, a speed and an end framing/,
  );
  assert.match(
    theme("living"),
    /continue what the subject is already doing.*one visible contact and its result/,
  );
  assert.match(
    theme("action"),
    /what takes the weight or impact.*recovery the last frame lands on/,
  );
  assert.match(theme("atmosphere"), /Hold the composition.*already in motion carries the clip/);
  assert.match(theme("dialogue"), /a short line.*listener's reply, nod or reaction/);
  assert.match(theme("reaction"), /through the eyes and head.*end on that response/);
  assert.match(theme("uncensored"), /already in the frame[\s\S]*Explicit content is allowed/);
  assert.match(theme("custom"), /instruction decides what happens.*without changing it\./);
});

test("a ticked modifier's text reaches the prompt, folded in alongside the theme", () => {
  const system = instructions({
    ...shapes.grok,
    writing: { theme: "cinematic", modifiers: ["uncensored-modifier"] },
  });
  assert.match(system, /Uncensored Modifier\. Add a little more flesh in motion\./);
  assert.match(system, /Fold these modifiers into the same through-line/);
  // Without any modifier, the line and its heading both disappear, with no stray blank line.
  const plain = instructions({ ...shapes.grok, writing: { theme: "cinematic" } });
  assert.doesNotMatch(plain, /Fold these modifiers/);
  assert.doesNotMatch(plain, /\n\n\n/);
});

test("Animate's request caps modifiers at three and drops duplicates", () => {
  assert.deepEqual(
    animateRequest({ theme: "cinematic", modifiers: ["a", "a", "b", "c", "d"] }).modifiers,
    ["a", "b", "c"].slice(0, maxModifiers),
  );
  assert.equal(maxModifiers, 3);
});

test("an unknown modifier is a 400, and an uncensored one needs Uncensored Models", () => {
  assert.equal(issue({}, { theme: "cinematic", modifiers: ["not-a-modifier"] }), 400);
  assert.equal(issue({}, { theme: "cinematic", modifiers: ["uncensored-modifier"] }), 403);
  assert.equal(
    issue({ uncensoredModels: true }, { theme: "cinematic", modifiers: ["uncensored-modifier"] }),
    undefined,
  );
});

test("H3 Animate disables thinking on the two verified DeepSeek Flash routes", async () => {
  for (const [shape, model, expected] of [
    [shapes.wrapped, "cloud/deepseek-flash", "none"],
    [shapes.sections, "cloud/deepseek-flash-uncensored", "none"],
    [shapes.grok, "cloud/deepseek-flash", undefined],
    [shapes.wrapped, "cloud/other", undefined],
  ] as const) {
    const sent: { reasoning_effort?: string }[] = [];
    const engine = createAssistant(
      {
        STUDIO_ASSISTANT_URL: "http://bifrost.invalid",
        STUDIO_ASSISTANT_KEY: "fixture-key",
        STUDIO_ASSISTANT_CLOUD_MODEL: model,
      },
      {
        log: {},
        fetchImpl: async (url, options) => {
          if (!String(url).endsWith("/chat/completions")) return Response.json({ data: [] });
          sent.push(JSON.parse(options?.body as string));
          return Response.json({
            choices: [{ message: { content: "The skater rolls forward." } }],
          });
        },
      },
    );
    await write({
      engine: engine!,
      ...shape,
      writing: { theme: "action", source: "A skater on concrete" },
    });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].reasoning_effort, expected);
  }
});

test("quiet source motion and explicit dialogue keep their own scope within a short clip", async () => {
  const requests: (ChatMessage & { content: string })[][] = [];
  const instruction =
    'Track her step towards her friend, then she says "Ready?" and waits for his nod.';
  for (const writing of [
    { theme: "living", source: "A person holding a cup by a window" },
    { theme: "dialogue", source: "Two people beside a window" },
    { theme: "custom", source: "Two people beside a window", instruction },
    { theme: "action", source: "A skater poised at a ramp" },
  ]) {
    await write({
      engine: {
        ...engine,
        chat: async (request) => {
          requests.push(request.messages as (ChatMessage & { content: string })[]);
          return { text: "A motion prompt." };
        },
      },
      ...shapes.grok,
      writing,
      clip: { seconds: 5 },
    });
  }
  for (const [system] of requests) {
    assert.match(
      system.content,
      /a visible change under way from the first second, then the result or reaction/,
    );
    assert.match(
      system.content,
      /a brief hold can let the result read without adding another event/,
    );
    assert.match(system.content as string, /give the camera one behavior and state it once/);
    assert.match(system.content as string, /without making every person speak/);
    assert.match(system.content as string, /Assign each line to one established speaker/);
    assert.match(system.content as string, /shortening it for physical action and pauses/);
    assert.match(system.content as string, /only 5 seconds long/);
  }
  assert.match(
    requests[0][0].content,
    /continue what the subject is already doing.*one visible contact and its result/,
  );
  assert.match(requests[1][0].content, /listener's reply, nod or reaction if time allows/);
  assert.match(requests[2][0].content, /Name any requested camera behavior/);
  assert.ok(requests[2][1].content.includes(`Instruction: ${instruction}`));
  assert.match(
    requests[3][0].content,
    /one energetic action the space and the things within reach allow/,
  );
});

test("the beats and their pacing scale with the clip's length", () => {
  const pace = (seconds: number) =>
    instructions({ ...shapes.grok, writing: { theme: "action" }, clip: { seconds } });
  assert.match(pace(5), /two connected beats of about 2\.5 seconds each/);
  assert.match(pace(5), /land by about 3 seconds/);
  assert.match(pace(8), /three connected beats of about 2\.7 seconds each[^:]*: the start state/);
  assert.match(pace(10), /three connected beats of about 3\.3 seconds each/);
  assert.match(pace(10), /land by about 6 seconds/);
  assert.match(pace(10), /needs more than 10 seconds/);
  assert.match(pace(10), /its visible development, then the result or reaction/);
});

test("the clip's length and frame rate come from the control the profile runs on", () => {
  const frames = { defaults: { frames: 192, fps: 24, duration: 5 } };
  assert.deepEqual(clip({}, frames), { seconds: 8, fps: 24 });
  assert.deepEqual(clip({ frames: 288 }, frames), { seconds: 12, fps: 24 });
  assert.deepEqual(clip({ duration: 10 }, { capabilities: { duration: true } }), {
    seconds: 10,
    fps: 0,
  });
  assert.deepEqual(clip({}, {}), { seconds: 0, fps: 0 });
});

const video = { id: "video:test", label: "Motion", kind: "video" };
const calls: ChatOptions[] = [];
const engine = {
  model: async (call: string) => `local/${call}`,
  supportsVision: async () => false,
  chat: async (body: ChatOptions) => {
    calls.push(body);
    body.onThinking?.("A push-in suits a bird.");
    body.onDelta?.('"The camera slowly pushes in."');
    return { text: '"The camera slowly pushes in."', thinking: "A push-in suits a bird." };
  },
};
const user = (features: Record<string, boolean>) =>
  ({
    authenticated: true,
    role: "user" as const,
    features: { promptAssistant: true, ...features },
  }) as unknown as NonNullable<Parameters<typeof writingIssue>[1]["account"]>;
const issue = (features: Record<string, boolean>, writing: Record<string, unknown>) =>
  writingIssue(writingRequest({ kind: "animate", ...writing }), {
    engine: engine as Assistant,
    account: user(features),
  })?.status;

test("Animate is admitted only for known themes, with restricted themes behind Uncensored Models", () => {
  assert.equal(issue({}, { theme: "cinematic" }), undefined);
  assert.equal(issue({}, { theme: "dialogue" }), undefined);
  assert.equal(issue({}, { theme: "dance" }), 400);
  assert.equal(issue({}, { theme: "custom" }), 400);
  for (const theme of ["uncensored"]) {
    assert.equal(issue({}, { theme }), 403);
    assert.equal(issue({ uncensoredModels: true }, { theme }), undefined);
  }
  assert.equal(issue({ promptAssistant: false }, { theme: "cinematic" }), 403);
  // Dream's Uncensored needs it too.
  const dream = (features: Record<string, boolean>) =>
    writingIssue(writingRequest({ kind: "dream", uncensored: true }), {
      engine: engine as Assistant,
      account: user(features),
    });
  assert.equal(dream({})?.status, 403);
  assert.equal(dream({ uncensoredModels: true }), null);
  // A client can't pass off its own text as the written prompt.
  assert.equal(
    (
      writingRequest({ kind: "animate", theme: "living", prompt: "x", thinking: "y" }) as {
        prompt?: string;
      }
    ).prompt,
    undefined,
  );
});

test("the writing stage streams the motion prompt and its thinking with room to think", async () => {
  const shown: string[][] = [];
  const stage = fixtureStage({
    engine,
    account: () => undefined,
    profiles: async () => [video],
    guide: () => null,
    frame: async () => assert.fail("a text-only model is never shown the frame"),
    dream: () => ({ text: () => undefined, allowsUncensored: () => false }),
    resultItem: (ownerId, itemId) =>
      ownerId === "" && itemId === "source-bird"
        ? { resultMetadata: { title: "Amber Bird", notes: "Avoid camera movement." } }
        : undefined,
    taste: () => ({
      on: true,
      guidance: "Keep the camera calm.",
      prefer: "",
      learnt: "",
      exclusions: ["smoking"],
    }),
  });
  const written = await stage(
    {
      ownerId: "",
      parentItemId: "source-bird",
      input: {
        profileId: video.id,
        frames: 120,
        fps: 24,
        writing: {
          kind: "animate",
          theme: "cinematic",
          source: "An amber bird",
          instruction: "Track the bird as it takes off.",
        },
        resultSet: {
          id: "set-1",
          title: "Birds",
          context: { series: "Aviary", notes: "The bird was rescued from a storm." },
        },
      },
    } as unknown as StageJob,
    {
      signal: new AbortController().signal,
      onThinking: (piece) => shown.push(["thinking", piece]),
      onDelta: (piece) => shown.push(["prompt", piece]),
    },
  );
  assert.deepEqual(written, {
    prompt: "The camera slowly pushes in.",
    thinking: "A push-in suits a bird.",
    model: "local/animate",
  });
  assert.deepEqual(shown, [
    ["thinking", "A push-in suits a bird."],
    ["prompt", '"The camera slowly pushes in."'],
  ]);
  assert.match(calls[0].messages![0].content as string, /a reason, a speed and an end framing/);
  assert.match(calls[0].messages![0].content as string, /only 5 seconds long at 24 fps/);
  assert.match(calls[0].messages![1].content as string, /An amber bird/);
  // The story an MCP chat gave its set reaches the writer, then Prompt Writing's taste.
  assert.match(
    calls[0].messages![1].content as string,
    /Story context.*series Aviary; notes: The bird was rescued from a storm\.[\s\S]*Their guidance: Keep the camera calm\.\nNever include these or anything equivalent: smoking/,
  );
  assert.match(
    calls[0].messages![1].content as string,
    /Editorial context.*"title":"Amber Bird","notes":"Avoid camera movement\."[\s\S]*\nInstruction: Track the bird as it takes off\.$/,
  );
  // Dream's own clips keep only the Exclusions, which apply everywhere.
  await stage(
    {
      ownerId: "",
      dream: { uncensored: false },
      input: {
        profileId: video.id,
        writing: { kind: "animate", theme: "cinematic", source: "An amber bird" },
      },
    } as unknown as StageJob,
    { signal: new AbortController().signal, onThinking() {}, onDelta() {} },
  );
  assert.match(
    calls.at(-1)!.messages![1].content as string,
    /\nNever include these or anything equivalent: smoking$/,
  );
  assert.doesNotMatch(calls.at(-1)!.messages![1].content as string, /Their guidance/);
  const uncensored = await write({
    engine,
    profile: video,
    guide: null,
    writing: { theme: "uncensored" },
  });
  assert.equal(uncensored.model, "local/animate");
  await assert.rejects(
    write({
      engine: { ...engine, chat: async () => ({ text: "", thinking: "Out of tokens." }) },
      profile: video,
      guide: null,
      writing: { theme: "living" },
    }),
    /unusable reply/,
  );
});

test("the writer sees the first frame when the model reads images, and reads its caption otherwise", async () => {
  const frame = { mime: "image/jpeg", data: "AAAA" };
  const asked: (string | undefined)[][] = [];
  const stage = (vision: boolean, described = "") =>
    fixtureStage({
      engine: { ...engine, supportsVision: async () => vision },
      account: () => undefined,
      profiles: async () => [video],
      guide: () => null,
      frame: async (_account, assetId) => (asked.push(["frame", assetId]), frame),
      caption: (_account, assetId) => (asked.push(["caption", assetId]), described),
    })(
      {
        ownerId: "",
        input: {
          profileId: video.id,
          referenceAssets: [{ assetId: "frame-1", slot: "image" }],
          writing: { kind: "animate", theme: "living", source: "An amber bird" },
        },
      } as unknown as StageJob,
      { signal: new AbortController().signal } as Parameters<
        ReturnType<typeof createPromptStage>
      >[1],
    );
  calls.length = 0;
  await stage(true, "A small amber bird on a branch.");
  const [system, request] = calls[0].messages!;
  assert.equal(typeof system.content, "string");
  assert.ok(Array.isArray(request.content));
  assert.deepEqual(asked, [["frame", "frame-1"]]);
  assert.match(system.content as string, /You can see that frame\. Read it before writing/);
  assert.doesNotMatch(system.content as string, /under \d+ words/);
  assert.deepEqual(request.content[1], {
    type: "image_url",
    image_url: { url: "data:image/jpeg;base64,AAAA" },
  });
  assert.match((request.content[0] as { text: string }).text, /An amber bird/);
  assert.doesNotMatch((request.content[0] as { text: string }).text, /What the frame shows/);
  // A text-only writer reads the frame's caption instead.
  asked.length = calls.length = 0;
  await stage(false, "A small amber bird on a branch.");
  assert.deepEqual(asked, [["caption", "frame-1"]]);
  assert.match(calls[0].messages![0].content as string, /its description below says what it shows/);
  assert.match(
    calls[0].messages![1].content as string,
    /made from: An amber bird\nWhat the frame shows: A small amber bird on a branch\./,
  );
  // Without a caption it keeps to the prompt.
  calls.length = 0;
  await stage(false);
  assert.equal(typeof calls[0].messages![1].content as string, "string");
  assert.match(calls[0].messages![0].content as string, /keep to what the prompt below states/);
  assert.doesNotMatch(calls[0].messages![1].content as string, /What the frame shows/);
});

test("a queued video uses the recorded backend's reference mode guide, timing and start frame", async () => {
  const stage = fixtureStage({
    engine: { ...engine, supportsVision: async () => true },
    account: () => undefined,
    profiles: async () => [
      {
        ...video,
        prompting: { mode: { id: "default", rules: ["Use the default format."] } },
        backendOptions: [
          {
            id: "comfyui",
            profile: {
              ...video,
              prompting: { mode: { id: "generate", rules: ["Use the Generate format."] } },
              mediaInputs: [{ id: "style" }, { id: "start", role: "start" }],
              imageModes: {
                reference: {
                  prompting: { mode: { id: "first-frame", rules: ["Write a shot heading."] } },
                  defaults: { frames: 96, fps: 24 },
                },
              },
            },
          },
        ],
      },
    ],
    guide: loadMcpPrompting(),
    frame: async (_account, assetId) => {
      assert.equal(assetId, "last-frame");
      return { mime: "image/jpeg", data: "AAAA" };
    },
  });
  calls.length = 0;
  await stage(
    {
      input: {
        profileId: video.id,
        profileBackend: "comfyui",
        referenceAssets: [
          { assetId: "style-reference", slot: "style" },
          { assetId: "last-frame", slot: "start" },
        ],
        writing: {
          kind: "animate",
          theme: "custom",
          instruction: "Follow its flight.",
          source: "A bird takes flight",
          extend: true,
        },
      },
    } as unknown as StageJob,
    { signal: new AbortController().signal } as Parameters<ReturnType<typeof createPromptStage>>[1],
  );
  assert.equal(calls.length, 1);
  const [system, request] = calls[0].messages!;
  assert.equal(typeof system.content, "string");
  assert.ok(Array.isArray(request.content));
  assert.match(system.content as string, /first-frame.*Write a shot heading\./);
  assert.doesNotMatch(system.content as string, /Use the (default|Generate) format\./);
  assert.match(system.content as string, /only 4 seconds long at 24 fps/);
  assert.match(
    (request.content[0] as { text: string }).text,
    /The clip so far was made from: A bird takes flight/,
  );
  assert.equal(
    (request.content[1] as { image_url: { url: string } }).image_url.url,
    "data:image/jpeg;base64,AAAA",
  );
});

test("A Dream clip's reply ends with its card's title and why, kept out of the prompt", () => {
  assert.deepEqual(
    clipName(
      "She turns and waves.\nShe laughs.\n\nTitle: Wave Goodbye\nWhy: A tracked turn into a wave",
    ),
    {
      text: "She turns and waves.\nShe laughs.",
      title: "Wave Goodbye",
      why: "A tracked turn into a wave",
    },
  );
  assert.deepEqual(clipName("She turns and waves."), { text: "She turns and waves." });
});

test("the built motion prompt grounds, paces and voices each kind of clip", async () => {
  const h3 = { id: "radiance:minimax-h3", label: "MiniMax H3", family: "minimax_h3" };
  const fastH3 = { id: "radiance:fasth3", label: "FastH3", family: "minimax-h3" };
  const wan = { id: "video:wan", label: "Wan 2.2", family: "wan22" };
  const source = "A fisherman mending a net on a wooden dock at dawn";
  type Case = {
    name: string;
    profile: Partial<MotionProfile>;
    writing?: Partial<MotionOptions["writing"]>;
    clip?: { seconds?: number; fps?: number };
    caption?: string;
    has?: RegExp[];
    lacks?: RegExp[];
    user?: RegExp[];
  };
  const cases: Case[] = [
    {
      name: "one continuous present-tense shot",
      profile: h3,
      has: [/one continuous shot in the present tense/, /no cuts, scene changes, transitions/],
    },
    {
      name: "one subject carries the action",
      profile: h3,
      has: [/carried by one subject/, /Anyone else in frame reacts or holds their place/],
    },
    {
      name: "at most one secondary motion",
      profile: wan,
      has: [/move at most one other thing/, /everything else stays as the frame has it/],
    },
    {
      name: "motion plausible for the subject",
      profile: wan,
      has: [/an animal with its own gait/, /an object only as a hand, gravity/],
    },
    {
      name: "the opening clause anchors subject, place and shot size",
      profile: h3,
      has: [/Anchor the shot in one short opening clause/, /where they are and the shot size/],
    },
    {
      name: "an extension continues rather than re-anchoring",
      profile: h3,
      writing: { extend: true },
      has: [/Don't replay its action/],
      lacks: [/Anchor the shot/],
      user: [/The clip so far was made from/],
    },
    {
      name: "a caption grounds a writer that cannot see the frame",
      profile: h3,
      caption: "An old man in a blue jumper on a grey dock, net across his knees.",
      has: [/its description below says what it shows/],
      user: [/What the frame shows: An old man in a blue jumper/],
    },
    {
      name: "H3 gets ambience and action sound cues",
      profile: h3,
      has: [/ambience of this place under the whole clip/, /at the moment it makes them/],
    },
    {
      name: "FastH3 gets the same sound cues",
      profile: fastH3,
      clip: { seconds: 12 },
      has: [/makes sound with the picture/, /Add no sound whose source/],
    },
    {
      name: "a silent model gets no sound cues",
      profile: wan,
      has: [/makes no sound/],
      lacks: [/ambience of this place/],
    },
    {
      name: "a short clip keeps the camera still or one short follow",
      profile: wan,
      clip: { seconds: 5, fps: 16 },
      has: [/under about 5 seconds, a locked camera or one short follow/, /about 80 words/],
    },
    {
      name: "a long clip may carry one slow move",
      profile: fastH3,
      clip: { seconds: 12 },
      has: [/three connected beats/, /one slow move from start to end/, /about 130 words/],
    },
    {
      name: "the camera gets one behavior suited to the action",
      profile: h3,
      has: [/give the camera one behavior and state it once/, /locked off or barely moving/],
    },
    {
      name: "a requested camera wins",
      profile: h3,
      writing: { theme: "custom", instruction: "Orbit slowly around him." },
      has: [/Name any requested camera behavior/],
      user: [/Instruction: Orbit slowly around him\./],
    },
    {
      name: "the reply is checked before it is sent",
      profile: h3,
      has: [/Before replying, check: one continuous shot/, /does not establish/],
    },
  ];
  for (const item of cases) {
    const messages: { content: string }[][] = [];
    await write({
      engine: {
        ...engine,
        chat: async (request) => {
          messages.push(request.messages as { content: string }[]);
          return { text: "A motion prompt." };
        },
      },
      profile: item.profile,
      writing: { theme: "living", source, ...item.writing },
      clip: item.clip ?? { seconds: 8 },
      caption: () => item.caption ?? "",
    });
    const [system, user] = messages[0];
    for (const pattern of item.has ?? []) assert.match(system.content, pattern, item.name);
    for (const pattern of item.lacks ?? []) assert.doesNotMatch(system.content, pattern, item.name);
    for (const pattern of item.user ?? []) assert.match(user.content, pattern, item.name);
  }
});
