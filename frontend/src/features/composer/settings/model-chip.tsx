import { Show } from "solid-js";

import { type MediaModel, useModelName } from "../../../queries/models/models";
import { isClass, useModelClasses } from "../../../queries/models/work";
import { Segmented } from "../../../ui/buttons/segmented";
import { PickerChip } from "../../../ui/pickers/picker-chip";
import { Dot, ModelList } from "../../models/model-list";
import { modelLabel } from "../../models/profile";
import { useCurrent } from "../draft/current";
import { chooseModel, composer, draft } from "../draft/draft";
import { Recipes } from "./recipes";

/**
 * Draft or Quality, in one press: a Fast model at about 1K, or a Quality one at its own size. Neither
 * shows as chosen while the draft is neither, as on a cloud model or a Fast one at a larger size, and
 * it goes where only one of them has a model.
 */
export function ModeSwitch() {
  const { current, mode, classKind } = useCurrent();
  const classes = useModelClasses();
  const rows = () => (composer.kind === "image" ? classes.rows(classKind()) : []);
  const choose = (mode: "draft" | "quality") => {
    const p = current(),
      row = rows().find((r) => r.id === (mode === "draft" ? "fast" : "quality"));
    // A Fast model picked by name stays, as a draft.
    if (mode === "draft" && p?.caps.speed === "fast" && !p.cloud && !isClass(draft().model))
      return chooseModel(p, true);
    if (row) chooseModel(row);
  };
  return (
    <Show when={rows().length > 1}>
      <Segmented
        label="Mode"
        // Taller than the chips on touch, it takes a chip's room, so its row doesn't grow as it loads.
        class="shrink-0 pointer-coarse:-my-1"
        value={mode()}
        onChange={(v) => v && choose(v)}
        options={[
          { value: "draft", label: "Draft", title: "A fast model at about 1K" },
          { value: "quality", label: "Quality", title: "A quality model at its full size" },
        ]}
      />
    </Show>
  );
}

/** The Model chip: the draft's model, or Fast or Quality and what it comes to, the class left to the Draft and Quality switch where that names it. */
export function ModelChip(props: { shrink?: boolean } = {}) {
  const modelName = useModelName();
  const { list, current, mode, classKind } = useCurrent();
  const classes = useModelClasses();
  const rows = () => (composer.kind === "audio" ? [] : classes.rows(classKind()));
  const chosen = () =>
    rows().find((r) => r.id === draft().model && r.comesTo === current()?.id) ?? current();
  const shown = () => (mode() && rows().length > 1 ? current() : chosen());
  const name = (p: MediaModel) => modelLabel({ ...p, name: p.name || modelName(p.id) }, list());
  return (
    <PickerChip
      label="Model"
      tall
      shrink={props.shrink}
      text={
        <span class="flex min-w-0 items-center gap-1.5">
          <Dot state={current()?.state ?? ""} />
          <span class="truncate">{shown() ? name(shown()!) : "Model"}</span>
        </span>
      }
    >
      {(close) => (
        <ModelList
          list={list()}
          classes={rows()}
          current={chosen()?.id}
          beside={<Recipes onDone={close} />}
          onPick={(p) => {
            chooseModel(p, mode() === "draft");
            close();
          }}
        />
      )}
    </PickerChip>
  );
}
