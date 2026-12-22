import { flush } from "solid-js";
import { describe, expect, it } from "vitest";

import { captureContext, describeRoute } from "./problem-context";
import {
  addMarkedProblem,
  exitReviewMode,
  markedProblems,
  removeMarkedProblem,
  reviewMode,
  startReviewMode,
} from "./problem-report";

describe("problem reporting context", () => {
  it("derives screen labels and safe route targets without query parameters", () => {
    expect(describeRoute("/images?q=secret-prompt#hash")).toEqual({
      route: "/images",
      screen: "Images",
    });
    expect(describeRoute("/videos/42?token=private")).toEqual({
      route: "/videos/42",
      screen: "Videos · Viewer",
      target: "video:42",
    });
    expect(describeRoute("/settings/model-policy")).toEqual({
      route: "/settings/model-policy",
      screen: "Settings · Model Policy",
    });
    expect(describeRoute("/library/styles")).toEqual({
      route: "/library/styles",
      screen: "Library · Styles",
    });
    expect(describeRoute("/chat/9")).toEqual({
      route: "/chat/9",
      screen: "Chat",
      target: "chat:9",
    });
    expect(describeRoute("/unknown")).toEqual({
      route: "/unknown",
      screen: "Studio",
    });
  });

  it("captures viewport and build metadata cleanly", () => {
    expect(
      captureContext("/images/7", "", {
        desktop: false,
        dpr: 3,
        height: 844,
        standalone: true,
        touchOnly: true,
        width: 390,
      }),
    ).toEqual({
      build: "dev",
      device: "Phone · 390×844 @3x · Installed · Touch",
      route: "/images/7",
      screen: "Images · Viewer",
      target: "image:7",
    });
  });

  it("tracks review mode marks in memory and clears them on exit", () => {
    startReviewMode();
    flush();
    expect(reviewMode()).toBe(true);

    const ctx = captureContext("/images", "2026.12.19", {
      desktop: true,
      dpr: 2,
      height: 900,
      standalone: false,
      touchOnly: false,
      width: 1440,
    });
    addMarkedProblem(ctx, "  Toolbar overlaps title  ");
    addMarkedProblem(ctx, "Second issue");
    flush();
    expect(markedProblems()).toHaveLength(2);
    expect(markedProblems()[0]!.note).toBe("Toolbar overlaps title");

    removeMarkedProblem(markedProblems()[0]!.id);
    flush();
    expect(markedProblems()).toHaveLength(1);

    exitReviewMode();
    flush();
    expect(reviewMode()).toBe(false);
    expect(markedProblems()).toHaveLength(0);
  });
});
