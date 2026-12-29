import hljs from "highlight.js/lib/core";
import { common, createLowlight } from "lowlight";
import { flush } from "solid-js";
import { expect, test, vi } from "vitest";

import { GRAMMARS, highlight, loaded, loadGrammar } from "./markdown-grammars";

test("every common language is offered under all its names", () => {
  expect(Object.keys(GRAMMARS).sort()).toEqual(Object.keys(common).sort());
  for (const [name, { aliases = [] }] of Object.entries(GRAMMARS))
    expect(common[name]!(hljs).aliases ?? [], name).toEqual(aliases);
});

test("a language reads itself and what it holds alone, and highlights as all of them would", async () => {
  const text = '<style>a { color: red }</style><script>let a = "b";</script>';
  const swift = vi.spyOn(GRAMMARS.swift!, "load");
  expect(loaded("html")).toBe(false);
  await loadGrammar("html");
  flush();
  expect(loaded("html")).toBe(true);
  expect(highlight("html", text)).toEqual(createLowlight(common).highlight("xml", text).children);
  expect(swift).not.toHaveBeenCalled();
});

test("an unknown language stays plain", async () => {
  await loadGrammar("brainfuck");
  await loadGrammar(undefined);
  flush();
  expect(loaded("brainfuck")).toBe(false);
});

test("a language that failed to load is asked for again", async () => {
  const load = vi.spyOn(GRAMMARS.sql!, "load").mockRejectedValueOnce(new Error("offline"));
  await loadGrammar("sql");
  flush();
  expect(loaded("sql")).toBe(false);
  await loadGrammar("sql");
  flush();
  expect(loaded("sql")).toBe(true);
  expect(load).toHaveBeenCalledTimes(2);
});
