import { expect, test, vi } from "vitest";

import type { StoreCharacter } from "../../../api/types.gen";
import { characterShape } from "./character-shape";

const people = ["Wren", "Ash"].map((name, id) => ({ id, name }) as StoreCharacter);

test("Character never offers New Character… before the saved people are read", () => {
  const open = vi.fn();
  const early = characterShape(undefined, open);
  expect(early).toEqual({ label: "Character", disabled: true, items: [] });
  // The row an open menu holds keeps its name and submenu as they arrive.
  const row = characterShape(people, open);
  expect([row.label, row.items?.map((r) => r.label)]).toEqual([
    early.label,
    ["Ash", "Wren", "New Character…"],
  ]);
  row.items![0]!.onSelect!();
  row.items![2]!.onSelect!();
  expect(open.mock.calls).toEqual([[people[1]], []]);
});

test("with nobody saved it is New Character… itself", () => {
  expect(characterShape([], () => {})).toMatchObject({
    label: "New Character…",
    slot: "Character",
  });
  expect(characterShape([], () => {}).items).toBeUndefined();
});
