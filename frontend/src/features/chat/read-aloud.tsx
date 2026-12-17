import { Square, Volume2 } from "lucide";
import { createSignal } from "solid-js";

import { useModels } from "../../queries/models";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { toast } from "../../ui/toast";
import { composer } from "../composer/draft";

/** The reply being read aloud; one plays at a time. */
const [reading, setReading] = createSignal<number>();
let player: HTMLAudioElement | undefined;
const stop = () => {
  player?.pause();
  player = undefined;
  setReading(undefined);
};

/** Read Aloud for a reply: Radiance speaks it as it streams, in the Audio tab's speech model and voice. */
export function useReadAloud() {
  const models = useModels();
  return (chat: string, message: number): MenuItem =>
    reading() === message
      ? { label: "Stop Reading", icon: <Icon of={Square} />, onSelect: stop }
      : {
          label: "Read Aloud",
          icon: <Icon of={Volume2} />,
          onSelect: () => {
            stop();
            const { model, voice } = composer.audio;
            const speech =
              models.data?.find((m) => m.id === model)?.capabilities.audioKind === "speech";
            const query = new URLSearchParams(speech ? { model, ...(voice && { voice }) } : {});
            const audio = new Audio(
              `/api/plugins/chat/conversations/${chat}/messages/${message}/speech?${query}`,
            );
            player = audio;
            setReading(message);
            audio.onended = () => player === audio && stop();
            audio.onerror = () => {
              if (player !== audio) return;
              stop();
              toast.error("This reply couldn't be read aloud.");
            };
            void audio.play().catch(() => {});
          },
        };
}
