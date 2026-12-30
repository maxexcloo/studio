import { afterAll, beforeAll, expect, test, vi } from "vitest";

const heard = new Map<string, (e: object) => void>();
const button = { checkVisibility: () => true };
const hidden = { checkVisibility: () => false };
const field = { checkVisibility: () => true };
/** An overlay holding a button, then a hidden and a shown text field unless it has none. */
const holding = (fields: object[]) =>
  ({
    querySelectorAll: (selector: string) =>
      selector.startsWith("button")
        ? [button, ...fields]
        : selector.includes("input")
          ? fields
          : [],
  }) as unknown as HTMLElement;

// Test files share globals, so only the two stubbed here are put back.
const before = { addEventListener: globalThis.addEventListener, document: globalThis.document };
let desktop = true;
let overlay: typeof import("./overlay");
beforeAll(async () => {
  vi.stubGlobal("addEventListener", (type: string, on: (e: object) => void) => heard.set(type, on));
  vi.stubGlobal("document", { documentElement: { toggleAttribute() {} } });
  vi.doMock("../../lib/history/back", () => ({}));
  vi.doMock("../../lib/screen/viewport", () => ({ desktop: () => desktop }));
  vi.doMock("./backdrop", () => ({}));
  overlay = await import("./overlay");
});
afterAll(() => {
  for (const path of ["../../lib/history/back", "../../lib/screen/viewport", "./backdrop"])
    vi.doUnmock(path);
  Object.assign(globalThis, before);
});

test("a press opens on a shown text field or the overlay itself, a key on the first control", () => {
  const pick = overlay.firstControl();
  heard.get("pointerdown")!({});
  expect(pick(holding([hidden, field]))).toBe(field);
  expect(pick(holding([]))).toBeUndefined();
  heard.get("keydown")!({ key: "Enter" });
  expect(pick(holding([hidden, field]))).toBe(button);
});

test("a phone opens on the overlay itself, so its keyboard stays down", () => {
  desktop = false;
  heard.get("keydown")!({ key: "Enter" });
  expect(overlay.firstControl()(holding([field]))).toBeUndefined();
  expect(overlay.firstField(holding([field]))).toBeUndefined();
});
