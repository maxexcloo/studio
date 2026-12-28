// How items set side by side are named, apart from the tiles' differences as only Compare and the viewer use it.
import type { StoreMedia } from "../../api/types.gen";
import { factsOf, type Part, settings } from "./differences";

/** Where a fact sits among the others, by its key's kind, so labels read in a fixed order. */
const ORDER = ["word", "model", "lora", "steps", "cfg", "size", "seed"];
const rank = (key: string) => ORDER.indexOf(key.split(":")[0]);

/** "detail 0.8" as "0.8 detail"; any other setting as it is. */
function strengthFirst(p: Part): Part {
  const lora = p.label === "LoRA" && /^(.+) (\S+)$/.exec(p.value);
  if (!lora) return p;
  const short = `${lora[2]} ${lora[1]}`;
  return { ...p, text: `LoRA ${short}`, short };
}

/** Text cut short enough to name a side. */
const cut = (text: string) => (text.length > 32 ? `${text.slice(0, 31)}…` : text);

/**
 * What items set side by side differ in: the settings' labels ("Prompt", "Model", … "Seed"), each
 * item's name by its own values (its title or the words only its prompt has first, its seed only
 * where nothing else differs; "" where nothing sets it apart) and each item's differences in full.
 * A LoRA is written with its strength first, which a narrow side then never cuts off.
 */
export function contrast(items: StoreMedia[]) {
  const all = items.map(
    (m) => new Map([...settings(factsOf(m))].map(([key, p]) => [key, strengthFirst(p)])),
  );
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
