// What a template is made for, beside its words: every template says it the same way, Studio's own too.
import { Show } from "solid-js";

import type { LibraryNeed, LibrarySpeech } from "../../../api/types.gen";
import { dataOf, type RecordData } from "../../../app/library/library-data";
import { useLibraryItems } from "../../../queries/library/library";
import { Select } from "../../../ui/fields/select";
import { SwitchRow } from "../../../ui/fields/switch";
import { TextField } from "../../../ui/fields/text-field";
import { byLabel } from "../../../ui/menus/menu-items";

type Set = (patch: Partial<RecordData>) => void;

const SPEECH = [
  { value: "", label: "Automatic", description: "Read from the instruction." },
  { value: "asked", label: "As Instructed", description: "People talk as it asks." },
  { value: "silent", label: "Nobody Talks", description: "Only natural sound." },
  { value: "talk", label: "People Talk", description: "Someone in the picture speaks." },
  { value: "open", label: "Up to the Scene", description: "Whatever suits the picture." },
];
const NEEDS = [
  { value: "", label: "Nothing" },
  { value: "cuts", label: "Cuts", description: "Hidden on models that can't cut." },
  { value: "sound", label: "Sound", description: "Hidden on models without sound." },
];

/** What an Animate or Edit & Recreate template does in its menu, and what it finds for itself. */
export function MenuFields(props: { data: RecordData; set: Set }) {
  const d = () => props.data;
  return (
    <>
      <SwitchRow
        label="Lead the Menu"
        hint="Sits above the folders and finds its idea in the picture."
        checked={d().open === true}
        onChange={(on) =>
          props.set(
            on
              ? { open: true, dynamic: true, group: undefined, pick: undefined }
              : { open: undefined, fresh: undefined },
          )
        }
      />
      <Show
        when={d().open}
        fallback={
          <Show when={d().group}>
            <SwitchRow
              label="Pick for Me"
              hint="Chooses among its folder's templates that adapt to the picture."
              checked={d().pick === true}
              onChange={(on) => props.set({ pick: on || undefined, ...(on && { dynamic: true }) })}
            />
          </Show>
        }
      >
        <SwitchRow
          label="Avoid Recent Work"
          hint="Keeps apart from what you made lately."
          checked={d().fresh === true}
          onChange={(on) => props.set({ fresh: on || undefined })}
        />
      </Show>
    </>
  );
}

/** Who talks in a clip an Animate template makes, and what one of its modifiers takes and rules out. */
export function AnimateFields(props: { id: string; data: RecordData; set: Set }) {
  const d = () => props.data;
  const records = useLibraryItems(() => "styles");
  const others = () =>
    byLabel(
      (records.data ?? [])
        .filter((e) => {
          const { kind, modifier } = dataOf(e);
          return kind === "animate" && modifier && e.id !== props.id;
        })
        .map((e) => ({ value: e.id, label: e.name })),
    );
  // One since deleted still shows, so it can be cleared.
  const opposed = () => {
    const id = d().opposes;
    return id && !others().some((o) => o.value === id) ? [{ value: id, label: "Deleted" }] : [];
  };
  return (
    <>
      <Select
        label="Speech"
        value={d().speech ?? ""}
        options={SPEECH}
        onChange={(v) => props.set({ speech: (v || undefined) as LibrarySpeech | undefined })}
      />
      <Show when={d().modifier}>
        <Select
          label="Needs"
          value={d().needs ?? ""}
          options={NEEDS}
          onChange={(v) => props.set({ needs: (v || undefined) as LibraryNeed | undefined })}
        />
        <Select
          label="Can't Join"
          value={d().opposes ?? ""}
          options={[{ value: "", label: "None" }, ...others(), ...opposed()]}
          onChange={(v) => props.set({ opposes: v || undefined })}
        />
      </Show>
    </>
  );
}

/** The shape a template made for one screen asks for when it recreates a picture. */
export const ShapeField = (props: { data: RecordData; set: Set }) => (
  <TextField
    label="Recreate Shape"
    placeholder="The picture's own, or one such as 9:16"
    value={props.data.aspect ?? ""}
    onChange={(v) => props.set({ aspect: v.trim() || undefined })}
  />
);
