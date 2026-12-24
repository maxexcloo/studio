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
  it("opens nothing for a failure or another tool", () => {
    expect(toolLinks("variants", '{"error":"No"}')).toEqual([]);
    expect(toolLinks("search", '{"id":7}')).toEqual([]);
  });
});
