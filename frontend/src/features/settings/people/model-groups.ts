import { collate } from "../../../lib/lists/sort";
import { KINDS, type MediaModel } from "../../../queries/models/models";
import { familyOrder, headingOf } from "../../../ui/menus/menu-items";

const KIND_LABELS: Record<string, string> = { image: "Images", video: "Videos" };

/**
 * A model list's choices as its picker heads them, so each class's families turn on or off as a
 * whole: `Fast · Krea 2` to Cloud where it holds one kind; else those of each kind, `Fast Images ·
 * Krea 2` to `Cloud Videos`. A kind with no classes goes by family alone, or under its own name
 * beside others.
 */
export function modelGroups(models: MediaModel[]) {
  const one = new Set(models.map((m) => m.caps.kind)).size < 2;
  const kindAt = (m: MediaModel) =>
    [...Object.keys(KIND_LABELS), ...Object.keys(KINDS)].indexOf(m.caps.kind);
  // Beside other kinds a family goes unsaid, as the kind is the heading.
  const heading = (m: MediaModel) => (one || m.cloud || m.caps.speed ? headingOf(m) : "");
  const title = (m: MediaModel) => {
    const kind = !one && (KIND_LABELS[m.caps.kind] ?? KINDS[m.caps.kind] ?? "Other");
    const [head, ...family] = heading(m).split(" · ");
    return [[head, kind].filter(Boolean).join(" "), ...family].join(" · ");
  };
  const sorted = models.toSorted(
    (a, b) =>
      kindAt(a) - kindAt(b) || familyOrder(heading(a), heading(b)) || collate(a.name, b.name),
  );
  const out = new Map<string, MediaModel[]>();
  for (const m of sorted) out.set(title(m), [...(out.get(title(m)) ?? []), m]);
  return [...out];
}
