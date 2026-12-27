import { type MediaModel, useModelName } from "../../queries/models";
import { PickerChip } from "../../ui/picker-chip";
import { chooseModel } from "./draft";
import { Dot, ModelList } from "./model-list";
import { modelLabel } from "./profile";
import { Recipes } from "./recipes";
import { useCurrent } from "./submit";

/** The Model chip: the draft's model. */
export function ModelChip(props: { shrink?: boolean } = {}) {
  const modelName = useModelName();
  const { list, current } = useCurrent();
  const name = (p: MediaModel) => modelLabel({ ...p, name: p.name || modelName(p.id) }, list());
  return (
    <PickerChip
      label="Model"
      tall
      shrink={props.shrink}
      text={
        <span class="flex min-w-0 items-center gap-1.5">
          <Dot state={current()?.state ?? ""} />
          <span class="truncate">{current() ? name(current()!) : "Model"}</span>
        </span>
      }
    >
      {(close) => (
        <ModelList
          list={list()}
          current={current()?.id}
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
