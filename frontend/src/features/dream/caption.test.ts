import { describe, expect, it } from "vitest";

import { plainPrompt, titleOf } from "./caption";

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
