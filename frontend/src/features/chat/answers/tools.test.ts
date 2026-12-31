import { describe, expect, it } from "vitest";

import { runContext, toolInfo, toolLinks } from "./tool-info";
import { toolLine, toolOutcome } from "./tools";

const resolve = {
  model: (id: string) => ({ "flux-2": "Flux 2", "ltx-2": "LTX 2" })[id] ?? id,
  lora: (id: string) => ({ ink_v2: "Ink Wash", glow: "Soft Glow" })[id] ?? id,
};

describe("toolLinks", () => {
  it("opens a character or collection a call saved", () => {
    expect(toolLinks("characters", '{"id":2,"name":"Ada","appearance":"tall"}')).toEqual([
      { label: "Ada", href: "/settings/characters?q=Ada" },
    ]);
    expect(toolLinks("gallery", '{"id":"QX7","name":"Gums","count":3}')).toEqual([
      { label: "Gums", href: "/images?view=collection:QX7" },
    ]);
    expect(
      toolLinks("gallery", '{"id":"QX7","name":"Gums","count":5,"kinds":{"image":2,"video":3}}'),
    ).toEqual([{ label: "Gums", href: "/videos?view=collection:QX7" }]);
    expect(toolLinks("voices", '{"id":2,"name":"Ada","media":7,"transcript":"Hello."}')).toEqual([
      { label: "Ada", href: "/videos/7" },
    ]);
    expect(toolLinks("characters", '[{"id":2,"name":"Ada"}]')).toEqual([]);
  });
  it("opens nothing for a failure, another tool or a plugin whose reader isn't loaded", () => {
    expect(toolLinks("chat_presets", '{"error":"No"}')).toEqual([]);
    expect(toolLinks("variants", '{"id":7}')).toEqual([]);
    expect(toolLinks("search", '{"id":7}')).toEqual([]);
  });
});

describe("toolOutcome", () => {
  it("reads only the jobs a call queued", () => {
    expect(toolOutcome('{"jobs":[{"id":1,"status":"queued"}]}').jobs).toEqual([1]);
    expect(toolOutcome('[{"id":2,"status":"done"},{"id":3,"status":"queued"}]').jobs).toEqual([
      2, 3,
    ]);
    for (const records of [
      '{"comparisons":[{"id":4,"title":"Fog","status":"done","variants":[]}]}',
      '{"cards":[{"id":5,"status":"ready","jobs":[{"id":6,"status":"done"}]}]}',
      '{"proposals":[{"id":7,"title":"Harbours","status":"open"}]}',
    ])
      expect(toolOutcome(records)).toMatchObject({ jobs: [], media: [] });
  });
});

describe("toolLine", () => {
  const line = (args: object) => toolLine(JSON.stringify(args), resolve.model);
  it("names the models a call asked for as they show elsewhere", () => {
    expect(line({ prompt: "A pier", generation_model: "flux-2", variations: 3 })).toBe(
      "A pier · Flux 2 · 3",
    );
    expect(line({ models: ["flux-2", "ltx-2"], video_model: "ltx-2" })).toBe(
      "Flux 2, LTX 2 · LTX 2",
    );
  });
  it("keeps a model without a name, one given by number, and an ID that isn't a model's", () => {
    expect(line({ model: "gone-1", query: "flux-2" })).toBe("gone-1 · flux-2");
    expect(line({ model: 51370, sort: "newest" })).toBe("51370 · Newest");
  });
});

describe("toolInfo", () => {
  it("formats models with display names, kinds, tiers and defaults", () => {
    const info = toolInfo(
      "models",
      '{"kind":"image"}',
      JSON.stringify([
        {
          id: "flux-2",
          tier: "fast",
          editsImages: true,
          defaultFor: ["image"],
          capabilities: { kind: "image", loras: true },
        },
      ]),
      resolve,
    );
    expect(info.context).toBe("Image");
    expect(info.badge).toBe("1 Model");
    expect(info.rows).toEqual([
      { title: "Flux 2", badges: ["Fast", "Default", "Edits", "LoRAs"], detail: undefined },
    ]);
  });

  it("formats LoRA lists and single LoRA info with display names and strengths", () => {
    const listed = toolInfo(
      "loras",
      '{"action":"list","model":"flux-2"}',
      JSON.stringify([
        {
          name: "ink_v2",
          description: "Sumi-e wash texture.",
          strength: 0.8,
          strengthRange: [0.4, 1],
        },
      ]),
      resolve,
    );
    expect(listed.context).toBe("Flux 2");
    expect(listed.badge).toBe("1 LoRA");
    expect(listed.rows).toEqual([
      { title: "Ink Wash", badges: ["0.8 (0.4–1)"], detail: "Sumi-e wash texture." },
    ]);

    const detail = toolInfo(
      "loras",
      '{"action":"info","model":"flux-2","name":"ink_v2"}',
      JSON.stringify({
        id: "ink_v2",
        available: true,
        catalogue: {
          name: "Ink Wash",
          description: "Sumi-e wash texture.",
          data: { strength: 0.8, triggers: ["ink wash"], role: "style" },
        },
      }),
      resolve,
    );
    expect(detail.context).toBe("Ink Wash");
    expect(detail.badge).toBe("Available");
    expect(detail.lines).toContainEqual(["Triggers", "ink wash"]);
    expect(detail.lines).toContainEqual(["Role", "Style"]);
  });

  // The server's own shapes, so a card can't read a field no tool sends.
  const info = (name: string, args: object, value: unknown) =>
    toolInfo(name, JSON.stringify(args), JSON.stringify(value), resolve);

  it("tells a clear image from one that could not be inspected", () => {
    expect(info("inspect_image", { id: 1 }, { status: "clear" }).badge).toBe("No Issues");
    expect(info("inspect_image", { id: 1 }, { status: "issue", issue: "Two moons" }).badge).toBe(
      "Issue Found",
    );
    const failed = info(
      "inspect_image",
      { id: 1 },
      { status: "unavailable", reason: "No model can read images right now" },
    );
    expect(failed.badge).toBe("Not Checked");
    expect(failed.lines).toEqual([["Result", "No model can read images right now"]]);
  });

  it("lists the prompts ideas came to and how they were chosen", () => {
    const shown = info(
      "ideas",
      { prompt: "a dog" },
      {
        ideas: [
          { label: "Wet Sand", idea: "a terrier digs", prompt: "A terrier digs up wet sand." },
        ],
        chosen: "Kept 1 of 3 ideas, compared by words",
      },
    );
    expect(shown.badge).toBe("1 Idea");
    expect(shown.rows).toEqual([{ title: "Wet Sand", detail: "A terrier digs up wet sand." }]);
    expect(shown.lines).toEqual([["Chosen", "Kept 1 of 3 ideas, compared by words"]]);
  });

  it("tells whether a fault the person named was found", () => {
    const found = info(
      "inspect_image",
      { id: 1, fault: "Six fingers" },
      {
        status: "found",
        area: { left: 1, top: 1, right: 9, bottom: 9 },
        repair: "Redraw the hand on the pan.",
      },
    );
    expect(found.badge).toBe("Place Found");
    expect(found.lines).toEqual([["Repair", "Redraw the hand on the pan."]]);
    expect(info("inspect_image", { id: 1 }, { status: "not-found" }).badge).toBe("Not Found");
  });

  it("formats Activity's queue cleanly", () => {
    const activity = toolInfo(
      "queue",
      "{}",
      JSON.stringify({
        queue: { paused: false },
        jobs: [{ id: 1, kind: "video", model: "ltx-2", status: "running", prompt: "Harbour fog" }],
        waiting: [],
      }),
      resolve,
    );
    expect(activity.badge).toBe("1 Running");
    expect(activity.rows?.[0]?.badges).toContain("LTX 2");
  });

  it("lists the jobs Control Activity stopped in Studio's words", () => {
    const job = { id: 1, kind: "image", model: "flux-2", prompt: "Fog", status: "cancelled" };
    expect(info("control_queue", { action: "cancel" }, [job]).rows).toEqual([
      { title: "Fog", badges: ["Stopped", "Image", "Flux 2"] },
    ]);
  });

  it("tells Dream's pause for everyone apart from the queue's own", () => {
    const badge = (value: object) => info("control_queue", { action: "resume" }, value).badge;
    expect(badge({ dreamHeld: true })).toBe("Paused");
    expect(badge({ dreamHeld: false })).toBe("Running");
    expect(badge({ dreamHeld: true, held: false, paused: false })).toBe("Running");
  });

  it("shows the prompts the assistant wrote", () => {
    expect(
      info("rewrite_prompt", { prompt: "fog" }, { text: "Fog over a pier", negative: "text" })
        .lines,
    ).toEqual([
      ["Prompt", "Fog over a pier"],
      ["Negative", "text"],
    ]);
    expect(info("suggest_negative", { prompt: "fog" }, { text: "blur" }).lines).toEqual([
      ["Negative", "blur"],
    ]);
    expect(
      info(
        "suggest_prompt",
        { prompt: "fog" },
        { steps: [{ label: "Dawn", request: "Move it to dawn" }] },
      ).rows,
    ).toEqual([{ title: "Dawn", detail: "Move it to dawn" }]);
    expect(
      info(
        "suggest_prompt",
        { animate: 4 },
        { motion: [{ label: "Gull Steals Cap", request: "A gull lands." }] },
      ).rows,
    ).toEqual([{ title: "Gull Steals Cap", detail: "A gull lands." }]);
  });

  it("shows each version of a prompt whole", () => {
    const shown = info(
      "rewrite_prompt",
      { prompt: "a pier", variations: 2, vary: "the season" },
      { variations: ["A pier under snow", "A pier in spring rain"], writer: "flux-2" },
    );
    expect(shown.badge).toBe("2 Versions");
    expect(shown.context).toBe("the season");
    expect(shown.lines).toEqual([
      ["Version 1", "A pier under snow"],
      ["Version 2", "A pier in spring rain"],
    ]);
  });

  it("shows a recreation with what goes with its prompt", () => {
    const shown = info(
      "recreate_prompt",
      { id: 4, generation_model: "ltx-2" },
      {
        mediaId: 4,
        model: "ltx-2",
        prompt: "Fog rolls in",
        size: "768x512",
        seconds: 5,
        loras: [
          { name: "ink_v2", strength: 0.8, reason: "Wash" },
          { name: "x", title: "Grain", strength: 1, reason: "" },
        ],
      },
    );
    expect(shown.context).toBe("LTX 2");
    expect(shown.badge).toBe("Ready");
    expect(shown.lines).toEqual([
      ["Prompt", "Fog rolls in"],
      ["Size", "768 × 512"],
      ["Length", "5 s"],
      ["LoRAs", "Ink Wash (0.8), Grain (1)"],
    ]);
  });

  it("says a written character isn't saved", () => {
    const shown = info(
      "write_character",
      { words: "a sailor" },
      { name: "Ada", appearance: "Tall, with grey eyes" },
    );
    expect(shown.context).toBe("Ada");
    expect(shown.badge).toBe("Not Saved");
    expect(shown.lines).toEqual([
      ["Name", "Ada"],
      ["Appearance", "Tall, with grey eyes"],
    ]);
  });

  it("counts what the account made and lists chat presets", () => {
    const mine = info(
      "preferences",
      {},
      { role: "user", stats: { images: 3, videos: 1, audio: 0 } },
    );
    expect(mine.badge).toBe("4 Items");
    expect(mine.lines).toContainEqual(["Gallery", "3 Images · 1 Video"]);
    expect(
      info(
        "chat_presets",
        { action: "list" },
        {
          own: [{ name: "Helper", model: "flux-2" }],
          everyone: [{ name: "Brief", model: "ltx-2" }],
        },
      ).rows?.map((r) => [r.title, r.badges]),
    ).toEqual([
      ["Helper", ["Flux 2"]],
      ["Brief", ["LTX 2", "Everyone"]],
    ]);
  });

  it("says what calls folded into one line were about", () => {
    const list = (model: string) => ({
      arguments: JSON.stringify({ action: "list", model }),
      result: "[]",
    });
    expect(runContext("loras", [list("flux-2"), list("ltx-2"), list("flux-2")], resolve)).toBe(
      "Flux 2, LTX 2",
    );
  });
});
