import { describe, expect, it } from "vitest";

import type { DreamProject, DreamProjectInput } from "../../api/types.gen";
import { fieldChanges } from "./proposal-diff";

const project = {
  brief: { description: "A lighthouse at dusk", avoid: "" },
  constraints: {},
  enabled: true,
  favoured: false,
} as unknown as DreamProject;

describe("fieldChanges", () => {
  it("lists only the fields a suggestion changes, beyond the brief", () => {
    const draft = {
      ...project,
      brief: { ...project.brief, avoid: "fog" },
      enabled: false,
    } as DreamProjectInput;
    expect(fieldChanges(project, draft, { model: (id) => id, lora: (id) => id }, (t) => t)).toEqual(
      [
        { label: "Avoid", before: "", after: "fog" },
        { label: "Status", before: "Enabled", after: "Disabled" },
      ],
    );
  });
});
