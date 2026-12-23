import { firstReady } from "../../data/models";
import { useCloudModels, useMediaModels } from "../../queries/models";
import { useWorkDefaults } from "../../queries/settings";
import { Labelled } from "../../ui/group";
import { ModelSelect } from "../settings/model-select";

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
