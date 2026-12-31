import type { PluginReaders, ToolLink } from "../../app/tools/readers";
import { clip, finish, list, num, str, records } from "../../app/tools/words";
import { count } from "../../lib/values/format";
import { isRecord } from "../../lib/values/is-record";

function storyboardInfo(value: unknown) {
  if (!isRecord(value)) return undefined;
  const shots = (n: number) => (n ? count(n, "Shot") : "No Shots");
  if (Array.isArray(value.storyboards)) {
    const all = value.storyboards.filter(isRecord);
    return finish({
      badge: all.length ? count(all.length, "Storyboard") : "No Storyboards",
      rows: all.map((b) => ({
        title: str(b.title) || clip(str(b.brief), 80) || "Untitled Storyboard",
        badges: [shots(num(b.shots) ?? 0)],
      })),
    });
  }
  const rows = list(value.shots).filter(isRecord);
  return finish({
    context: str(value.title) || undefined,
    badge: shots(rows.length),
    rows: rows.map((s) => ({
      title: clip(str(s.prompt), 120),
      badges: [`${Math.round((num(s.length) ?? num(s.seconds) ?? 0) * 10) / 10} s`],
      detail: str(s.camera) || undefined,
    })),
  });
}

const links = (value: Record<string, unknown>): ToolLink[] =>
  records(value.storyboards, value).map((b) => ({
    label: b.title || "Open Storyboard",
    href: `/storyboard/${b.id}`,
  }));

export default {
  delete_storyboard: {},
  storyboard: { info: ({ value }) => storyboardInfo(value), links },
} satisfies PluginReaders<"storyboard">;
