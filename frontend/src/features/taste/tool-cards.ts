import type { PluginReaders, ToolLink, ToolReader } from "../../app/tools/readers";
import { finish, list, str, strings, type ToolResolvers, toolTitle } from "../../app/tools/words";
import { count } from "../../lib/values/format";
import { isRecord } from "../../lib/values/is-record";

function formatTasteSide(side: unknown, resolve: ToolResolvers): { text: string; count: number } {
  if (!isRecord(side)) return { text: "", count: 0 };
  const refs = list(side.refs)
    .filter(isRecord)
    .map((r) => {
      const kind = str(r.kind);
      const id = str(r.id);
      const label =
        kind === "models" ? resolve.model(id) : kind === "loras" ? resolve.lora(id) : id;
      const mark = r.always ? " (Always)" : r.never ? " (Never)" : "";
      return label ? `${label}${mark}` : "";
    })
    .filter(Boolean);
  const note = str(side.text);
  const parts = [...refs, ...(note ? [note] : [])];
  return { text: parts.join(", "), count: refs.length + (note ? 1 : 0) };
}

function tasteInfo(
  name: string,
  args: Record<string, unknown>,
  value: unknown,
  resolve: ToolResolvers,
) {
  if (name === "rate_lora") {
    const lora = str(args.name);
    const rating = str(args.rating);
    return finish({
      context: lora ? resolve.lora(lora) : undefined,
      badge: rating === "none" ? "Cleared" : rating ? toolTitle(rating) : "Updated",
    });
  }
  if (!isRecord(value)) return undefined;
  const prefs = isRecord(value.preferences) ? value.preferences : {};
  const likes = formatTasteSide(prefs.likes, resolve);
  const dislikes = formatTasteSide(prefs.dislikes, resolve);
  const areas = strings(prefs.areas).map(toolTitle);
  const notes = list(value.notes)
    .map((n) => (isRecord(n) ? str(n.text) || str(n.note) : str(n)))
    .filter(Boolean);
  const asks = list(value.asks)
    .map((a) => (isRecord(a) ? str(a.phrase) || str(a.text) : str(a)))
    .filter(Boolean);
  const suggestions = list(value.suggestions)
    .map((s) => (isRecord(s) ? str(s.title) : ""))
    .filter(Boolean);
  const badgeParts = [
    likes.count ? count(likes.count, "Like") : "",
    dislikes.count ? count(dislikes.count, "Avoid") : "",
    suggestions.length ? count(suggestions.length, "Suggestion") : "",
  ].filter(Boolean);
  return finish({
    badge:
      name === "edit_taste"
        ? "Saved"
        : badgeParts.join(" · ") || (notes.length ? count(notes.length, "Note") : "Empty"),
    lines: [
      ["Likes", likes.text],
      ["Avoids", dislikes.text],
      ["Applies To", areas.join(", ")],
      ["Notes", notes.slice(0, 6).join(" · ")],
      ["Learnt", asks.slice(0, 6).join(", ")],
      ["Suggestions", suggestions.slice(0, 6).join(" · ")],
    ],
  });
}

const links = (): ToolLink[] => [{ label: "Taste", href: "/dream-settings/taste" }];

const info: ToolReader["info"] = ({ name, args, value, resolve }) =>
  tasteInfo(name, args, value, resolve);
export default {
  edit_taste: { info, links },
  rate_lora: { info },
  refresh_taste: { info },
  reset_taste: {},
  taste: { info, links },
  tidy_taste: { info, links },
} satisfies PluginReaders<"taste">;
