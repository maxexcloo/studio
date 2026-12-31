import { expect, test, vi } from "vitest";

const opened: string[] = [];
vi.stubGlobal("history", {
  state: null,
  replaceState: (_state: unknown, _title: string, to: string) => void opened.push(to),
});
vi.stubGlobal("location", { pathname: "/audio/7", search: "?from=/chat/c1" });
const { moved } = await import("./moved");

test("Audio's old addresses open the same place on Videos", () => {
  expect(opened).toEqual(["/videos/7?from=/chat/c1"]);
  expect(moved("/audio")).toBe("/videos?output=audio");
  expect(moved("/audio?origin=chat&origin-ref=c1")).toBe(
    "/videos?output=audio&origin=chat&origin-ref=c1",
  );
  expect(moved("/audio/7")).toBe("/videos/7");
  for (const path of ["/videos", "/videos/7", "/audiobook", "/"]) expect(moved(path)).toBe(path);
});
