import { describe, expect, it } from "vitest";

import { runContext, toolInfo } from "./tool-info";
import { toolLinks, toolOutcome } from "./tools";

const resolve = {
  model: (id: string) => ({ "flux-2": "Flux 2", "ltx-2": "LTX 2" })[id] ?? id,
  lora: (id: string) => ({ ink_v2: "Ink Wash", glow: "Soft Glow" })[id] ?? id,
};

describe("toolLinks", () => {
  it("opens a comparison a call ran and each project it listed", () => {
    expect(toolLinks("variants", '{"id":7,"jobIds":[1,2]}')).toEqual([
      { label: "Open Comparison", href: "/compare/7" },
    ]);
    expect(toolLinks("project", '{"projects":[{"id":3,"name":"Harbour"}]}')).toEqual([
      { label: "Harbour", href: "/dream-settings/projects?project=3" },
    ]);
  });
  it("opens a storyboard a call made and each it listed", () => {
    expect(toolLinks("storyboard", '{"id":4,"title":"","shots":[]}')).toEqual([
      { label: "Open Storyboard", href: "/storyboard/4" },
    ]);
    expect(toolLinks("storyboard", '{"storyboards":[{"id":5,"title":"Pier"}]}')).toEqual([
      { label: "Pier", href: "/storyboard/5" },
    ]);
  });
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
    expect(toolLinks("characters", '[{"id":2,"name":"Ada"}]')).toEqual([]);
  });
  it("opens Taste and Dream from their tool calls", () => {
    expect(toolLinks("taste", '{"likes":{"text":"","refs":[]}}')).toEqual([
      { label: "Taste", href: "/dream-settings/taste" },
    ]);
    expect(toolLinks("dream", '{"cards":[]}')).toEqual([{ label: "Open Dream", href: "/dream" }]);
    expect(toolLinks("dream", '{"proposals":[]}')).toEqual([
      { label: "Suggestions", href: "/dream-settings/suggestions" },
    ]);
  });
  it("opens Civitai models and inspected Reddit posts", () => {
    expect(
      toolLinks("civitai", '{"id":42,"name":"Harbour Style","type":"LORA","versions":[]}'),
    ).toEqual([{ label: "Harbour Style", href: "/browse/civitai/models/42" }]);
    expect(toolLinks("civitai", '{"items":[{"id":1,"name":"A","type":"LORA"}]}')).toEqual([
      { label: "A", href: "/browse/civitai/models/1" },
    ]);
    expect(
      toolLinks(
        "reddit_look",
        '{"posts":[{"id":"abc123","title":"Coastal Light","subreddit":"pics"}]}',
      ),
    ).toEqual([{ label: "Coastal Light", href: "/browse/reddit/r/pics/comments/abc123" }]);
    expect(toolLinks("reddit", '{"post":{"id":"xyz","title":"Dawn","subreddit":"art"}}')).toEqual([
      { label: "Dawn", href: "/browse/reddit/r/art/comments/xyz" },
    ]);
  });
  it("opens nothing for a failure or another tool", () => {
    expect(toolLinks("variants", '{"error":"No"}')).toEqual([]);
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

  it("formats taste preferences without printing raw field keys", () => {
    const info = toolInfo(
      "taste",
      "{}",
      JSON.stringify({
        preferences: {
          likes: {
            text: "warm harbour light",
            refs: [
              { kind: "models", id: "flux-2" },
              { kind: "words", id: "film grain", always: true },
            ],
          },
          dislikes: {
            text: "",
            refs: [{ kind: "loras", id: "glow", never: true }],
          },
          areas: ["dream", "chats"],
        },
      }),
      resolve,
    );
    expect(info.badge).toBe("3 Likes · 1 Avoid");
    expect(info.lines).toContainEqual(["Likes", "Flux 2, film grain (Always), warm harbour light"]);
    expect(info.lines).toContainEqual(["Avoids", "Soft Glow (Never)"]);
    expect(info.lines).toContainEqual(["Applies To", "Dream, Chats"]);
  });

  it("formats Dream status and Activity queue cleanly", () => {
    const dream = toolInfo(
      "dream",
      '{"action":"status"}',
      JSON.stringify({
        paused: false,
        status: "running",
        ready: 9,
        pending: 3,
        counts: { image: { ready: 7, pending: 2 }, video: { ready: 2, pending: 1 } },
        image: { used: 12, limit: 30 },
        video: { used: 3, limit: 10 },
        today: {
          image: { new: 12, comparison: 0, existing: 0 },
          video: { new: 3, comparison: 0, existing: 0 },
        },
      }),
      resolve,
    );
    expect(dream.badge).toBe("9 Ready");
    expect(dream.lines).toContainEqual(["Images", "7 Ready · 12 of 30 Today"]);
    expect(dream.lines).toContainEqual(["Videos", "2 Ready · 3 of 10 Today"]);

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

  it("lists comparisons, Dream's cards and its discards", () => {
    expect(
      info(
        "comparisons",
        { action: "list" },
        { comparisons: [{ id: 4, title: "Fog", prompt: "p", status: "done", variants: [{}, {}] }] },
      ).rows,
    ).toEqual([{ title: "Fog", badges: ["Done", "2 Variants"], detail: "p" }]);
    expect(
      info(
        "dream",
        { action: "cards" },
        {
          cards: [
            {
              id: 5,
              kind: "image",
              prompt: "Fog",
              source: "explore",
              jobs: [{ id: 6, model: "flux-2", modelName: "Flux 2", status: "done" }],
            },
          ],
        },
      ).rows,
    ).toEqual([{ title: "Fog", badges: ["Image", "Flux 2", "Explore"] }]);
    const discards = info(
      "dream",
      { action: "discards" },
      {
        results: [{ key: "k", mediaId: 7, kind: "image", prompt: "Fog", reason: "similar" }],
        nextCursor: "",
      },
    );
    expect(discards.badge).toBe("1 Discard");
    expect(discards.rows).toEqual([{ title: "Fog", badges: ["Image", "Similar"] }]);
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
