import { describe, expect, it } from "vitest";

import { toolLinks } from "./tools";

describe("toolLinks", () => {
  it("opens a comparison a call ran and each project it listed", () => {
    expect(toolLinks("variants", '{"id":7,"jobIds":[1,2]}')).toEqual([
      { label: "Open Comparison", href: "/compare/7" },
    ]);
    expect(toolLinks("project", '{"projects":[{"id":3,"name":"Harbour"}]}')).toEqual([
      { label: "Harbour", href: "/dream-settings/projects?project=3" },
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
