import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";

// What the picker draws needs a browser; its keys don't.
const DRAWN = ["../marks/empty", "../fields/text-field"];
let pickerKeys: typeof import("./grouped-picker").pickerKeys;
beforeAll(async () => {
  for (const path of DRAWN) vi.doMock(path, () => ({}));
  ({ pickerKeys } = await import("./grouped-picker"));
});
afterAll(() => DRAWN.forEach((path) => vi.doUnmock(path)));

class Input {}
/** An option that keeps its highlight and whether it was picked. */
const option = () => {
  let lit = false;
  return {
    click: vi.fn(),
    hasAttribute: () => lit,
    scrollIntoView() {},
    toggleAttribute: (_: string, on: boolean) => (lit = on),
  };
};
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
  const rows = [option(), option(), option()];
  const on = {
    currentTarget: { querySelectorAll: () => rows } as unknown as HTMLElement,
    target: new Input() as EventTarget,
  };
  return {
    lit: () => rows.findIndex((o) => o.hasAttribute()),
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
