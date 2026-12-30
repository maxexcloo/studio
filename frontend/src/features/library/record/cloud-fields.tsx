import { Show } from "solid-js";

import type { RecordData } from "../../../app/library/library-data";
import { firstReady } from "../../../data/models/models";
import { useCloudModels, useMediaModels } from "../../../queries/models/models";
import { useWorkDefaults } from "../../../queries/models/work";
import { SwitchRow } from "../../../ui/fields/switch";
import { Labelled } from "../../../ui/rows/group";
import { ModelSelect } from "../../models/model-select";
import { CommaField } from "./comma-field";

/** The kind a cloud model makes, by its ID; nothing for a Radiance model. */
export function useCloudKind() {
  const cloud = useCloudModels();
  return (id: string): "image" | "video" | undefined => {
    const m = cloud.data?.find((x) => x.id === id);
    return m && (m.kind === "video" ? "video" : "image");
  };
}

/** A cloud model's record: the local model its work moves to when the cloud can't run it. */
export function LocalFallback(props: {
  kind: "image" | "video";
  value?: string;
  onChange: (id: string | undefined) => void;
}) {
  const media = useMediaModels();
  const work = useWorkDefaults();
  const local = () => media.list(props.kind).filter((m) => !m.cloud);
  // Unset, Studio moves the work to the default model of the kind, else the closest working one.
  const automatic = () => {
    const chosen = props.kind === "video" ? work.data?.videoModel : work.data?.imageModel;
    const m = local().find((x) => x.id === chosen) ?? firstReady(local());
    return m ? `Automatic · ${m.name}` : "Automatic";
  };
  return (
    <Labelled label="Local Fallback">
      <ModelSelect
        label="Local Fallback"
        models={local()}
        value={props.value || undefined}
        unset={automatic()}
        onChange={props.onChange}
      />
    </Labelled>
  );
}

/**
 * A cloud model's record: what it takes, as Studio knows it until something here is changed. Its
 * gateway lists little but its name.
 */
export function CloudTakes(props: {
  id: string;
  kind: "image" | "video";
  data: RecordData;
  set: (patch: Partial<RecordData>) => void;
}) {
  const cloud = useCloudModels();
  const known = () => cloud.data?.find((m) => m.id === props.id);
  const says = () => props.data.cloud ?? {};
  const put = (patch: NonNullable<RecordData["cloud"]>) =>
    props.set({ cloud: { ...says(), ...patch } });
  return (
    <>
      <Show
        when={props.kind === "video"}
        fallback={
          <SwitchRow
            label="Edit Pictures"
            hint="Takes a picture to change."
            checked={says().edit ?? !!known()?.capabilities.edit}
            onChange={(edit) =>
              put({ edit, references: edit ? known()?.capabilities.references || 1 : 0 })
            }
          />
        }
      >
        <SwitchRow
          label="Sound"
          hint="Its clips have sound."
          checked={says().audio ?? !!known()?.capabilities.audio}
          onChange={(audio) => put({ audio })}
        />
        <SwitchRow
          label="End Picture"
          hint="A clip can end on a picture."
          checked={says().endFrame ?? !!known()?.capabilities.endFrame}
          onChange={(endFrame) => put({ endFrame })}
        />
      </Show>
      <CommaField
        label="Shapes"
        values={says().aspects ?? known()?.aspects}
        onChange={(aspects) => put({ aspects })}
      />
      <CommaField
        label="Resolutions"
        values={says().resolutions ?? known()?.resolutions}
        onChange={(resolutions) => put({ resolutions })}
      />
      <Show when={props.kind === "image"}>
        <CommaField
          label="Qualities"
          values={says().qualities ?? known()?.qualities}
          onChange={(qualities) => put({ qualities })}
        />
      </Show>
    </>
  );
}
