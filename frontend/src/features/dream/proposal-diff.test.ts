import { describe, expect, it } from "vitest";

import type { DreamProject, DreamProjectInput } from "../../api/types.gen";
import { fieldChanges } from "./proposal-diff";

const project = {
  brief: { description: "A lighthouse at dusk", avoid: "" },
  constraints: {},
  enabled: true,
  favoured: false,
} as unknown as DreamProject;
const names = {
  model: (id: string) => id,
  lora: (id: string) => id,
  character: (id: number) => (id === 1 ? "Mara" : undefined),
};

describe("fieldChanges", () => {
  it("lists only the fields a suggestion changes, beyond the brief", () => {
    const draft = {
      ...project,
      brief: { ...project.brief, avoid: "fog" },
      enabled: false,
    } as DreamProjectInput;
    expect(fieldChanges(project, draft, names, (t) => t)).toEqual([
      { label: "Avoid", before: "", after: "fog" },
      { label: "Status", before: "Enabled", after: "Disabled" },
    ]);
  });

  it("leaves out the status of a new project", () => {
    expect(fieldChanges(undefined, project as DreamProjectInput, names, (t) => t)).toEqual([
      { label: "Brief", before: "", after: "A lighthouse at dusk" },
    ]);
  });

  it("names who a suggestion casts, leaving out a deleted character", () => {
    const draft = { ...project, cast: { characters: [1, 2], taste: true } } as DreamProjectInput;
    expect(fieldChanges(project, draft, names, (t) => t)).toEqual([
      { label: "Cast", before: "", after: "Mara, Dream Characters" },
    ]);
  });
});
