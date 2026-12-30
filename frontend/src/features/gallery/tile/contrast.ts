// How items set side by side are named, apart from the tiles' differences as only Compare and the viewer use it.
import type { StoreMedia } from "../../../api/types.gen";
import { factsOf, settings } from "./differences";

/** Where a fact sits among the others, by its key's kind, so labels read in a fixed order. */
const ORDER = ["word", "model", "lora", "steps", "cfg", "size", "seed"];
const rank = (key: string) => ORDER.indexOf(key.split(":")[0]);

/** Text cut short enough to name a side. */
const cut = (text: string) => (text.length > 32 ? `${text.slice(0, 31)}…` : text);

/**
 * What items set side by side differ in: the settings' labels ("Prompt", "Model", … "Seed"), each
 * item's name by its own values (its title or the words only its prompt has first, its seed only
 * where nothing else differs; "" where nothing sets it apart) and each item's differences in full.
 */
export function contrast(items: StoreMedia[]) {
  const all = items.map((m) => settings(factsOf(m)));
  const keys = [...new Set(all.flatMap((s) => [...s.keys()]))];
  const varied = keys
    .filter((k) => new Set(all.map((s) => s.get(k)?.text)).size > 1)
    .sort((a, b) => rank(a) - rank(b));
  const named = varied.some((k) => k !== "seed") ? varied.filter((k) => k !== "seed") : varied;
  const labels = varied.map((k) => all.find((s) => s.has(k))!.get(k)!.label);
  const parts = all.map((s) => varied.flatMap((k) => s.get(k) ?? []));
  const names = items.map((m, i) => {
    const own = named.flatMap((k) => all[i].get(k) ?? []);
    const words = own.filter((p) => p.label === "Prompt").map((p) => p.short);
    const prompt = !words.length ? [] : [m.title || cut(words.join(", "))];
    return [...prompt, ...own.filter((p) => p.label !== "Prompt").map((p) => p.short)].join(" · ");
  });
  return { labels: [...new Set(labels)], names, parts };
}
