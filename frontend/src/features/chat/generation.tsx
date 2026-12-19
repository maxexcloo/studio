import { Image } from "lucide";
import { createMemo, createSignal, Show } from "solid-js";

import { firstReady } from "../../data/models";
import { desktop } from "../../lib/viewport";
import { type MediaModel, useMediaModels } from "../../queries/models";
import { useWorkDefaults } from "../../queries/settings";
import { Icon } from "../../ui/icon";
import { Segmented } from "../../ui/segmented";
import { Chip, CompactChips } from "../composer/chip";
import { ModelList } from "../composer/model-chip";
import { modelLabel } from "../composer/profile";
import { chatPrefs, saveChatPrefs } from "./current";

type Kind = "image" | "video";
type Choice = Kind | "off";

/** Turns generation on or off for a chat. */
const setPlain = (chat: string, plain: boolean) =>
  saveChatPrefs({
    plain: [...chatPrefs.plain.filter((c) => c !== chat), ...(plain ? [chat] : [])],
  });

/**
 * The models Chat generates on: the person's pick for each kind, else Studio's default, else the
 * first ready. Every reply sends them; the assistant uses another only when the person names it. A
 * chat set Off generates nothing and replies as plain text.
 */
export function useGenerationModels(chat: () => string) {
  const models = useMediaModels(),
    work = useWorkDefaults();
  const lists = createMemo(() => ({ image: models.list("image"), video: models.list("video") }));
  const picked = (kind: Kind) => {
    const list = lists()[kind];
    const own = kind === "image" ? chatPrefs.imageModel : chatPrefs.videoModel;
    const fallback = kind === "image" ? work.data?.imageModel : work.data?.videoModel;
    return (
      list.find((p) => p.id === own) ?? list.find((p) => p.id === fallback) ?? firstReady(list)
    );
  };
  return {
    lists,
    picked,
    /** The run's routing, as the chat routes take it. */
    routing: () => ({
      allowGeneration: !chatPrefs.plain.includes(chat()),
      imageModel: picked("image")?.id,
      videoModel: picked("video")?.id,
    }),
  };
}

/** The Composer's chip for the image and video models a chat generates on. */
export function GenerationChip(props: { chat: string }) {
  const { lists, picked } = useGenerationModels(() => props.chat);
  const off = () => chatPrefs.plain.includes(props.chat);
  const [kind, setKind] = createSignal<Kind>("image");
  const choice = (): Choice => (off() ? "off" : kind());
  const choose = (c: Choice) => {
    setPlain(props.chat, c === "off");
    if (c !== "off") setKind(c);
  };
  const pick = (p: MediaModel, close: () => void) => {
    saveChatPrefs(kind() === "image" ? { imageModel: p.id } : { videoModel: p.id });
    close();
  };
  const name = (p: MediaModel | undefined, k: Kind) => (p ? modelLabel(p, lists()[k]) : "Default");
  return (
    // Named as a group, since on desktop the chip itself reads as its image model.
    <span role="group" aria-label="Generation Models" class="contents">
      <CompactChips value={() => !desktop()}>
        <Chip
          label="Generation Models"
          shrink
          icon={<Icon of={Image} />}
          text={off() ? "Off" : name(picked("image"), "image")}
        >
          {(close) => (
            <div class="space-y-2">
              <Segmented<Choice>
                label="Output"
                class="w-full"
                value={choice()}
                onChange={choose}
                options={[
                  { value: "image", label: "Image" },
                  { value: "video", label: "Video" },
                  { value: "off", label: "Off" },
                ]}
              />
              <Show
                when={!off()}
                fallback={
                  <p class="px-1 py-2 text-sm text-muted">
                    This chat makes no pictures or videos and replies in plain text.
                  </p>
                }
              >
                <ModelList
                  list={lists()[kind()]}
                  current={picked(kind())?.id}
                  onPick={(p) => pick(p, close)}
                  limited
                />
              </Show>
            </div>
          )}
        </Chip>
      </CompactChips>
    </span>
  );
}
