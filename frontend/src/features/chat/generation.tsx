import { Image } from "lucide";
import { createMemo, createSignal, For } from "solid-js";

import { desktop } from "../../lib/viewport";
import { useCloudModels, useModels } from "../../queries/models";
import { useWorkDefaults } from "../../queries/settings";
import { Empty } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Segmented } from "../../ui/segmented";
import { Chip, Choice, CompactChips } from "../composer/chip";
import { abilities, modelLabel, profiles, type Profile } from "../composer/profile";
import { chatPrefs, saveChatPrefs } from "./current";

type Kind = "image" | "video";

/**
 * The models Chat generates on: the person's pick for each kind, else Studio's default, else the
 * first that runs at once. Every reply sends them, so the assistant never chooses the model.
 */
export function useGenerationModels() {
  const models = useModels(),
    cloud = useCloudModels(),
    work = useWorkDefaults();
  const lists = createMemo(() => ({
    image: profiles(models.data ?? [], cloud.data ?? [], "image"),
    video: profiles(models.data ?? [], cloud.data ?? [], "video"),
  }));
  const picked = (kind: Kind) => {
    const list = lists()[kind];
    const own = kind === "image" ? chatPrefs.imageModel : chatPrefs.videoModel;
    const fallback = kind === "image" ? work.data?.imageModel : work.data?.videoModel;
    return (
      list.find((p) => p.id === own) ??
      list.find((p) => p.id === fallback) ??
      list.find((p) => p.state === "resident") ??
      list[0]
    );
  };
  return {
    lists,
    picked,
    /** The run's routing, as the chat routes take it. */
    routing: () => ({ imageModel: picked("image")?.id, videoModel: picked("video")?.id }),
  };
}

/** The Composer's chip for the image and video models a chat generates on. */
export function GenerationChip() {
  const { lists, picked } = useGenerationModels();
  const [kind, setKind] = createSignal<Kind>("image");
  const pick = (p: Profile, close: () => void) => {
    saveChatPrefs(kind() === "image" ? { imageModel: p.id } : { videoModel: p.id });
    close();
  };
  const name = (p: Profile | undefined, k: Kind) => (p ? modelLabel(p, lists()[k]) : "Default");
  return (
    // Named as a group, since on desktop the chip itself reads as its image model.
    <span role="group" aria-label="Generation Models" class="contents">
      <CompactChips value={() => !desktop()}>
        <Chip
          label="Generation Models"
          icon={<Icon of={Image} />}
          text={name(picked("image"), "image")}
          class="w-80"
        >
          {(close) => (
            <div class="space-y-2">
              <Segmented<Kind>
                label="Output"
                class="w-full"
                value={kind()}
                onChange={setKind}
                options={[
                  { value: "image", label: "Image" },
                  { value: "video", label: "Video" },
                ]}
              />
              <p class="px-3 text-xs text-muted">
                {kind() === "image" ? "Images" : "Videos"} in this chat run on{" "}
                {name(picked(kind()), kind())}.
              </p>
              <For each={lists()[kind()]} fallback={<Empty class="py-6">No models.</Empty>}>
                {(p) => (
                  <Choice on={picked(kind())?.id === p.id} onClick={() => pick(p, close)}>
                    <span class="block truncate">{modelLabel(p, lists()[kind()])}</span>
                    <span class="block truncate text-xs text-muted">
                      {[p.family, abilities(p)].filter(Boolean).join(" · ")}
                    </span>
                  </Choice>
                )}
              </For>
            </div>
          )}
        </Chip>
      </CompactChips>
    </span>
  );
}
