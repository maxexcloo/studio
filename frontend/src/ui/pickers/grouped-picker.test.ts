import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

// What the picker draws needs a browser; its keys don't.
const DRAWN = ["../marks/empty", "../fields/text-field"];
let pickerKeys: typeof import("./grouped-picker").pickerKeys;
beforeAll(async () => {
  for (const path of DRAWN) vi.doMock(path, () => ({}));
  ({ pickerKeys } = await import("./grouped-picker"));
});
afterAll(() => DRAWN.forEach((path) => vi.doUnmock(path)));

/** An element as far as its attributes go. */
class Element {
  id = "";
  held = new Map<string, string>();
  getAttribute = (name: string) => this.held.get(name) ?? null;
  hasAttribute = (name: string) => this.held.has(name);
  setAttribute = (name: string, value: string) => void this.held.set(name, value);
  removeAttribute = (name: string) => void this.held.delete(name);
  toggleAttribute = (name: string, on: boolean) =>
    on ? this.setAttribute(name, "") : this.removeAttribute(name);
}
class Input extends Element {}
/** An option that keeps its highlight and whether it was picked. */
const option = () => Object.assign(new Element(), { click: vi.fn(), scrollIntoView() {} });
let frames: Map<number, () => void>;
const draw = () => {
  const due = [...frames.values()];
  frames.clear();
  due.forEach((frame) => frame());
};
beforeEach(() => {
  frames = new Map();
  let id = 0;
  vi.stubGlobal("HTMLInputElement", Input);
  vi.stubGlobal("requestAnimationFrame", (frame: () => void) => {
    frames.set(++id, frame);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (due: number) => frames.delete(due));
});
afterEach(() => vi.unstubAllGlobals());

const picker = () => {
  let rows = [option(), option(), option()];
  const field = new Input();
  const on = {
    currentTarget: Object.assign(new Element(), {
      querySelector: () => field,
      querySelectorAll: () => rows,
    }) as unknown as HTMLElement,
    target: field as unknown as EventTarget,
  };
  return {
    field,
    find: (found: typeof rows) => (rows = found),
    lit: () => rows.findIndex((o) => o.hasAttribute("data-highlighted")),
    press: (key: string) =>
      pickerKeys.onKeyDown({ ...on, key, preventDefault() {} } as unknown as KeyboardEvent &
        typeof on),
    rows,
    type: () => pickerKeys.onInput(on),
  };
};

test("an arrow pressed before a search's first match is highlighted still counts", () => {
  const { lit, press, rows, type } = picker();
  type();
  press("ArrowDown");
  draw();
  expect(lit()).toBe(1);
  press("Enter");
  expect(rows[1]!.click).toHaveBeenCalledOnce();
});

test("Enter straight after typing picks the first match, not the row highlighted before", () => {
  const { press, rows, type } = picker();
  type();
  draw();
  press("ArrowDown");
  press("ArrowDown");
  type();
  press("Enter");
  expect(rows[0]!.click).toHaveBeenCalledOnce();
  expect(rows[2]!.click).not.toHaveBeenCalled();
});

test("once the first match is highlighted, the arrows move on from it", () => {
  const { lit, press, type } = picker();
  type();
  draw();
  expect(lit()).toBe(0);
  press("ArrowDown");
  expect(lit()).toBe(1);
});

test("the search field names the option highlighted, and none once nothing matches", () => {
  const { field, find, press, rows, type } = picker();
  type();
  draw();
  expect(rows[0]!.id).not.toBe("");
  expect(field.getAttribute("aria-activedescendant")).toBe(rows[0]!.id);
  expect(field.hasAttribute("aria-controls")).toBe(true);
  press("ArrowDown");
  expect(rows[1]!.id).not.toBe(rows[0]!.id);
  expect(field.getAttribute("aria-activedescendant")).toBe(rows[1]!.id);
  find([]);
  type();
  draw();
  expect(field.hasAttribute("aria-activedescendant")).toBe(false);
});
