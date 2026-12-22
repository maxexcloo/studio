import { describe, expect, it } from "vitest";

import { plainPrompt, sideLabel, titleOf } from "./caption";

describe("plainPrompt", () => {
  it("shows H3's description without its markup", () => {
    const prompt = [
      "For the target video, at 0.00 seconds into the target video, <Picture 1> (from [Shot 1]) is fully referenced.",
      "",
      "integrated_multimodal_description: [Shot 1] Static full-body shot on the platform. The train cars pass. [Shot 2] At 00:03.000, the camera cuts to her hands.",
      "",
      "overall_soundscape: A low rumble.",
    ].join("\n");
    expect(plainPrompt(prompt)).toBe("Static full-body shot on the platform.");
  });

  it("drops speech tags and speaker IDs", () => {
    expect(
      plainPrompt("The fisherman (S1) says: <d>[English] Tide's turning.</d> He smiles."),
    ).toBe("The fisherman says: Tide's turning.");
  });

  it("keeps a plain prompt's first sentence", () => {
    expect(plainPrompt("A red fox in snow, soft light")).toBe("A red fox in snow, soft light");
    expect(plainPrompt("A red fox. In snow.")).toBe("A red fox.");
  });

  it("titles a card by its first clause", () => {
    expect(titleOf("A red fox in snow, soft light")).toBe("A red fox in snow");
    expect(titleOf("A red fox. In snow.")).toBe("A red fox");
  });
});

describe("sideLabel", () => {
  const name = (id: string) => ({ snap_v2: "Casual Snapshot", glow: "Soft Glow" })[id] ?? id;

  it("names a LoRA on each side, the one without it too", () => {
    expect(sideLabel("lora", "With snap_v2", name)).toBe("With Casual Snapshot");
    expect(sideLabel("lora", "Without snap_v2", name)).toBe("Without Casual Snapshot");
    expect(sideLabel("lora", "snap_v2 + glow", name)).toBe("Casual Snapshot + Soft Glow");
  });

  it("leads a strength side with its strength", () => {
    expect(sideLabel("strength", "snap_v2 0.4", name)).toBe("0.4 · Casual Snapshot");
  });

  it("keeps other labels", () => {
    expect(sideLabel("cfg", "Guidance 4", name)).toBe("Guidance 4");
  });
});
