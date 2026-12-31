import { type ToolLink, type ToolReader, toolReader } from "../../../app/tools/readers";
import {
  clip,
  finish,
  genericLines,
  itemLabel,
  num,
  statusLabel,
  str,
  type ToolInfo,
  type ToolResolvers,
  type ToolRow,
} from "../../../app/tools/words";
import { count } from "../../../lib/values/format";
import { isRecord } from "../../../lib/values/is-record";
import { studioTools } from "./studio-tools";
import { toolLine } from "./tools";

const readerOf = (name: string): ToolReader | undefined => studioTools[name] ?? toolReader(name);

const parse = (json: string | undefined): unknown => {
  if (!json) return undefined;
  try {
    return JSON.parse(json);
  } catch {
    return undefined;
  }
};

function genericInfo(
  argsJson: string | undefined,
  value: unknown,
  resolve: ToolResolvers,
): ToolInfo {
  const ctx = clip(toolLine(argsJson, resolve.model), 48) || undefined;
  if (Array.isArray(value)) {
    const rows: ToolRow[] = value.filter(isRecord).flatMap((item): ToolRow[] => {
      const title = itemLabel(item);
      const detail = str(item.description) || str(item.summary) || str(item.reason);
      return title ? [{ title, detail: detail ? clip(detail) : undefined }] : [];
    });
    return finish({
      context: ctx,
      badge: value.length ? count(value.length, "Item") : "None",
      rows: rows.length === value.length ? rows : undefined,
      lines: rows.length === value.length ? undefined : genericLines(value),
    });
  }
  if (isRecord(value)) {
    const mainList = Object.values(value).find((v) => Array.isArray(v) && v.length > 0) as
      | unknown[]
      | undefined;
    const badge = mainList
      ? count(mainList.length, "Item")
      : str(value.status)
        ? statusLabel(str(value.status))
        : num(value.count) !== undefined
          ? count(num(value.count)!, "Item")
          : undefined;
    return finish({ context: ctx, badge, lines: genericLines(value) });
  }
  return finish({ context: ctx, lines: genericLines(value) });
}

/** What several calls of one tool were each about, once each, for the line they fold into. */
export const runContext = (
  name: string,
  calls: { arguments?: string; result?: string }[],
  resolve: ToolResolvers,
) =>
  [
    ...new Set(calls.flatMap((c) => toolInfo(name, c.arguments, c.result, resolve).context ?? [])),
  ].join(", ");

/**
 * Turns any non-generation tool call and its JSON reply into a concise header context/badge plus
 * structured rows or readable lines so models, LoRAs, taste, dream and other tools show real info.
 */
export function toolInfo(
  name: string,
  argsJson: string | undefined,
  resultJson: string | undefined,
  resolve: ToolResolvers,
): ToolInfo {
  const args = parse(argsJson);
  const argObj = isRecord(args) ? args : {};
  const value = parse(resultJson);
  if (value === undefined)
    return { context: clip(toolLine(argsJson, resolve.model), 48) || undefined };
  if (isRecord(value) && typeof value.error === "string") return {};

  const specific = readerOf(name)?.info?.({ name, args: argObj, value, resolve });
  return specific ?? genericInfo(argsJson, value, resolve);
}

/**
 * What a call's result opens in Studio, such as a comparison it ran or a character it saved, each by
 * its name, as Studio's own screens show them.
 */
export function toolLinks(name: string, content: string | undefined): ToolLink[] {
  const value = parse(content);
  if (!isRecord(value) || typeof value.error === "string") return [];
  return readerOf(name)?.links?.(value, name) ?? [];
}
