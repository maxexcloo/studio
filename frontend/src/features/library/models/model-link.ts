import { fileTitle } from "../../../lib/values/format";

/**
 * The listed model an address names: by its ID, else by the file it serves, as a finished download's
 * link does. Several of Radiance's models can share a file, and not all of them are listed.
 */
export function linkedModel<T extends { id: string }>(
  name: string,
  listed: T[],
  fleet: { name: string; model?: string }[],
) {
  const ids = new Set(
    fleet.filter((e) => fileTitle(e.model?.split("/").at(-1) ?? "") === name).map((e) => e.name),
  );
  return listed.find((m) => m.id === name) ?? listed.find((m) => ids.has(m.id));
}
