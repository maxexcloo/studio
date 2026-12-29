import { type MediaModel, useModelName } from "../../queries/models";
import { type ClassKind, useModelClasses } from "../../queries/work";
import { PickerChip } from "../../ui/picker-chip";
import { chooseModel, composer, draft } from "./draft";
import { Dot, ModelList } from "./model-list";
import { modelLabel } from "./profile";
import { Recipes } from "./recipes";
import { useCurrent } from "./submit";

/** The Model chip: the draft's model, or Fast or Quality and what it comes to. */
export function ModelChip(props: { shrink?: boolean } = {}) {
  const modelName = useModelName();
  const { list, current } = useCurrent();
  const classes = useModelClasses();
  const rows = () => (composer.kind === "audio" ? [] : classes.rows(composer.kind as ClassKind));
  const chosen = () => rows().find((r) => r.id === draft().model) ?? current();
  const name = (p: MediaModel) => modelLabel({ ...p, name: p.name || modelName(p.id) }, list());
  return (
    <PickerChip
      label="Model"
      tall
      shrink={props.shrink}
      text={
        <span class="flex min-w-0 items-center gap-1.5">
          <Dot state={current()?.state ?? ""} />
          <span class="truncate">{chosen() ? name(chosen()!) : "Model"}</span>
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
            chooseModel(p);
            close();
          }}
        />
      )}
    </PickerChip>
  );
}
