import type { PluginReaders, ToolLink, ToolReader } from "../../app/tools/readers";
import {
  clip,
  finish,
  list,
  statusLabel,
  str,
  type ToolResolvers,
  records,
} from "../../app/tools/words";
import { count } from "../../lib/values/format";
import { isRecord } from "../../lib/values/is-record";

function comparisonsInfo(value: unknown, resolve: ToolResolvers) {
  if (!isRecord(value)) return undefined;
  if (Array.isArray(value.comparisons)) {
    const items = value.comparisons.filter(isRecord);
    return finish({
      badge: items.length ? count(items.length, "Comparison") : "None",
      rows: items.map((c) => ({
        title: str(c.title) || `Comparison #${c.id ?? ""}`,
        badges: [
          str(c.status) && statusLabel(str(c.status)),
          list(c.variants).length ? count(list(c.variants).length, "Variant") : "",
        ].filter(Boolean),
        detail: str(c.prompt) ? clip(str(c.prompt), 120) : undefined,
      })),
    });
  }
  // A comparison just queued answers with only its jobs.
  if (Array.isArray(value.jobIds))
    return finish({
      badge: value.jobIds.length ? `${count(value.jobIds.length, "Job")} Waiting` : "Created",
    });
  const variants = list(value.variants).filter(isRecord);
  if (variants.length || str(value.title)) {
    return finish({
      context: str(value.title) || undefined,
      badge: variants.length ? count(variants.length, "Variant") : undefined,
      rows: variants.map((v, i) => {
        const letter = String.fromCharCode(65 + i);
        const m = str(v.model);
        const label = str(v.label);
        return {
          title: `${letter} · ${label || (m ? resolve.model(m) : `Variant ${letter}`)}`,
          badges: [
            m && label ? resolve.model(m) : "",
            str(v.status) && statusLabel(str(v.status)),
          ].filter(Boolean),
        };
      }),
    });
  }
  return undefined;
}

/** The comparison a call ran or read, or each it listed. */
const links = (value: Record<string, unknown>): ToolLink[] =>
  records(value.comparisons, value).map((c) => ({
    label: Array.isArray(value.comparisons) && c.title ? c.title : "Open Comparison",
    href: `/compare/${c.id}`,
  }));

const comparison: ToolReader = {
  info: ({ value, resolve }) => comparisonsInfo(value, resolve),
  links,
};
export default { comparisons: comparison, variants: comparison } satisfies PluginReaders<"compare">;
