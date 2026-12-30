import { beforeEach, expect, test, vi } from "vitest";

import type { ChatConversation } from "../../../api/types.gen";

let plugins = ["shares"];
let links: { chatId: string; createdAt: number; url?: string }[] | undefined = [];
vi.stubGlobal("location", { origin: "https://studio.test", pathname: "/chat" });
vi.mock("@tanstack/solid-query", () => ({ useQuery: () => ({}) }));
vi.mock("../../../api/client", () => ({ api: {} }));
vi.mock("../../../data/plugin-cache/shares", () => ({ shareKeys: {} }));
vi.mock("../../../ui/notices/clipboard", () => ({}));
vi.mock("../../../lib/lists/ticked", () => ({ ticked: () => ({}) }));
vi.mock("../../../queries/client/client", () => ({
  ready: () => links,
  shared: (use: unknown) => use,
}));
vi.mock("../../../queries/account/settings", () => ({
  hasPlugin: (_: unknown, id: string) => plugins.includes(id),
  useMe: () => ({}),
}));
vi.mock("../../../ui/dialogs/dialogs", () => ({}));
vi.mock("../../../ui/marks/icon", () => ({ Icon: () => null }));
vi.mock("../../../ui/menus/menu", () => ({ newTab: () => [{ label: "Open in New Tab" }] }));
vi.mock("../../../ui/notices/toast", () => ({}));
vi.mock("../../items/send/show-results", () => ({}));
vi.mock("../conversation/asked", () => ({}));
vi.mock("./export", () => ({}));
vi.mock("../conversation/queries", () => ({}));

const { chatMenu } = await import("./chat-menu");
const { sectionsOf } = await import("../../../ui/menus/menu-rows.fixture");

const chat = { id: "a", title: "Wattles", status: "idle" } as ChatConversation;
const menu = (row: boolean, change: Partial<ChatConversation> = {}) =>
  chatMenu(
    { ...chat, ...change },
    () => {},
    () => [{ label: "Dream Project" }],
    row,
  );

beforeEach(() => {
  plugins = ["shares"];
  links = [];
});

test("a chat's row and its open menu share their sections, the row's opening it first", () => {
  const shared = [
    ["Dream Project", "Pin", "Rename…"],
    ["Copy Chat Link", "Export as Markdown", "Review Chat", "Share…", "Show in Gallery"],
    ["Delete"],
  ];
  expect(sectionsOf(menu(false))).toEqual(shared);
  expect(sectionsOf(menu(true))).toEqual([["Select", "Open in New Tab"], ...shared]);
  expect(menu(false)[0]!.divider).toBeFalsy();
  expect(sectionsOf(menu(false, { pinned: true }))[0]).toEqual([
    "Dream Project",
    "Unpin",
    "Rename…",
  ]);
});

test("a shared chat's Revoke Link is red beside Delete, and its public link joins Copy", () => {
  links = [{ chatId: "a", createdAt: 1, url: "https://studio.test/share/a" }];
  for (const row of [true, false]) {
    const items = menu(row);
    expect(sectionsOf(items).slice(-2)).toEqual([
      [
        "Copy: Chat Link, Public Link",
        "Export as Markdown",
        "Review Chat",
        "Update Link",
        "Show in Gallery",
      ],
      ["Revoke Link", "Delete"],
    ]);
    expect(items.filter((m) => m.danger).map((m) => m.label)).toEqual(["Revoke Link", "Delete"]);
  }
});

test("a chat has no sharing rows while Shares is off", () => {
  plugins = [];
  expect(sectionsOf(menu(false)).slice(1)).toEqual([
    ["Copy Chat Link", "Export as Markdown", "Review Chat", "Show in Gallery"],
    ["Delete"],
  ]);
});
