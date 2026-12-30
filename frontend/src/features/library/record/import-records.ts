// Library records read back from the files Download and Export save.
import { api } from "../../../api/client";
import type { LibraryEntry } from "../../../api/types.gen";
import { libraryKeys } from "../../../data/library/library-keys";
import { count } from "../../../lib/values/format";
import { isRecord } from "../../../lib/values/is-record";
import { queryClient } from "../../../queries/client/client";
import { saveItem } from "../../../queries/library/library";
import { confirmAction } from "../../../ui/dialogs/dialogs";
import { toast } from "../../../ui/notices/toast";

/** Reads the record Download saved, or the list Export saved, all of one kind. */
export async function readRecords(
  file: File,
  kind: string,
): Promise<LibraryEntry | LibraryEntry[]> {
  let saved: unknown;
  try {
    saved = JSON.parse(await file.text());
  } catch {
    throw new Error(`${file.name} isn't a file Studio saved.`);
  }
  const list = (saved as { entries?: unknown } | null)?.entries;
  const records = (Array.isArray(list) ? list : [saved]) as (Partial<LibraryEntry> | null)[];
  if (
    records.some((e) => e?.kind !== kind || typeof e.id !== "string" || typeof e.name !== "string")
  )
    throw new Error(`${file.name} isn't one of these records.`);
  return (Array.isArray(list) ? records : records[0]) as LibraryEntry | LibraryEntry[];
}

/** A value as text that doesn't depend on the order of its keys. */
const settled = (value: unknown) =>
  JSON.stringify(value, (_, v: unknown) =>
    isRecord(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v,
  );
const content = (e: LibraryEntry) => settled([e.name, e.description, e.data, e.uncensored]);

/** The records the Library lacks, and those it holds otherwise, each at the version it holds. */
export function compareRecords(records: LibraryEntry[], held: LibraryEntry[]) {
  const byId = new Map(held.map((e) => [e.id, e]));
  return {
    missing: records.filter((e) => !byId.has(e.id)).map((e) => ({ ...e, version: 0 })),
    differing: records.flatMap((e) => {
      const now = byId.get(e.id);
      return now && content(now) !== content(e) ? [{ ...e, version: now.version }] : [];
    }),
  };
}

/** Saves records one at a time, a new one as reviewed as it was and one replaced Changed, and says how it went. */
async function saveRecords(records: LibraryEntry[]) {
  const id = toast.loading(`Importing ${count(records.length, "Record")}…`);
  const failures: string[] = [];
  for (const e of records)
    try {
      await saveItem({ ...e, review: e.version ? false : undefined });
    } catch (error) {
      failures.push(`${e.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  void queryClient.invalidateQueries({ queryKey: libraryKeys.all });
  if (failures.length)
    toast.error(`${count(failures.length, "Record")} didn't import. ${failures[0]}`, { id });
  else toast.success(`Imported ${count(records.length, "Record")}`, { id });
}

/** Adds the records the Library lacks, then asks before replacing those that differ. */
export async function importRecords(kind: string, records: LibraryEntry[]) {
  const held = await api.request("GET /api/library/export/{kind}", { params: { kind } });
  const { missing, differing } = compareRecords(records, held.entries ?? []);
  if (missing.length) await saveRecords(missing);
  if (differing.length)
    confirmAction({
      title: "Replace Records",
      action: "Replace",
      body:
        differing.length === 1
          ? `${differing[0]!.name} differs from the file. The Library's version stays in its Versions.`
          : `${count(differing.length, "Record")} differ from the file. The Library's stay in their Versions.`,
      run: () => void saveRecords(differing),
    });
  else if (!missing.length) toast("Nothing to import: the Library holds every record already.");
}
