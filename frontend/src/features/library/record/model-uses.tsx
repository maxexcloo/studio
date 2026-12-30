import { Show } from "solid-js";

import { type RecordData } from "../../../app/library/library-data";
import { hasPlugin, useMe } from "../../../queries/account/settings";
import { useLibraryItems } from "../../../queries/library/library";
import { type MediaModel, useMediaModels, useModels } from "../../../queries/models/models";
import { SwitchRow } from "../../../ui/fields/switch";
import { Labelled } from "../../../ui/rows/group";
import { useChatModelLists } from "../../models/chat-model-options";
import { ModelSelect } from "../../models/model-select";
import { useCloudKind } from "./cloud-fields";
import { useLibraryModels } from "./queries";

/** What a model is used for beside being picked: the uncensored model that stands in for it, and Dream. */
export function ModelUses(props: {
  id: string;
  data: RecordData;
  uncensored?: boolean;
  set: (patch: Partial<RecordData>) => void;
}) {
  const me = useMe();
  const cloudKind = useCloudKind();
  const local = useModels();
  const media = useMediaModels();
  const chat = useChatModelLists();
  const listing = useLibraryModels();
  const records = useLibraryItems(() => "models");
  const cloud = () => !!cloudKind(props.id);
  const kind = () =>
    cloudKind(props.id) ??
    props.data.kind ??
    local.data?.find((m) => m.id === props.id)?.capabilities.kind;
  // Library's listing marks Radiance's uncensored models, and its records or their own names the cloud's.
  const marked = (m: MediaModel) =>
    listing.data?.some((r) => r.uncensored && (r.model as unknown as { id: string }).id === m.id) ||
    records.data?.some((r) => r.uncensored && r.id === m.id) ||
    (m.cloud && /uncensored/i.test(m.id));
  const versions = (): MediaModel[] => {
    const k = kind();
    const all =
      k === "chat"
        ? [...chat.local(), ...chat.cloud()]
        : k === "image" || k === "video"
          ? media.known(k)
          : [];
    return all.filter(
      (m) => m.id !== props.id && (marked(m) || m.id === props.data.uncensoredVersion),
    );
  };
  const offered = () =>
    !!me.data?.access.features?.uncensoredModels && !props.uncensored && versions().length > 0;
  return (
    <>
      <Show when={offered()}>
        <Labelled label="Uncensored Version">
          <ModelSelect
            label="Uncensored Version"
            models={versions()}
            value={props.data.uncensoredVersion || undefined}
            unset="None"
            onChange={(uncensoredVersion) => props.set({ uncensoredVersion })}
          />
          <p class="text-xs text-muted">
            Stands in for it where someone prefers uncensored models.
          </p>
        </Labelled>
      </Show>
      <Show when={hasPlugin(me, "dream") && ["image", "video"].includes(kind() ?? "")}>
        <SwitchRow
          label="Use in Dream"
          hint={
            cloud()
              ? "Dream may make cards on it while its provider reports a quota."
              : "Dream may make cards on this model."
          }
          checked={props.data.dream ?? !cloud()}
          onChange={(dream) => props.set({ dream })}
        />
      </Show>
    </>
  );
}
