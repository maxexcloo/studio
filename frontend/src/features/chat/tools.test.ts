import { describe, expect, it } from "vitest";

import { toolInfo } from "./tool-info";
import { toolLinks } from "./tools";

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
        image: { ready: 7, today: 12, limit: 30 },
        video: { ready: 2, today: 3, limit: 10 },
      }),
      resolve,
    );
    expect(dream.badge).toBe("9 Ready");
    expect(dream.lines).toContainEqual(["Images", "7 Ready · 12 of 30 Today"]);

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
});
