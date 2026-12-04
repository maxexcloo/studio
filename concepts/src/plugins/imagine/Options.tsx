import { useState } from "react";

import { useHost } from "@/core";
import {
  Button,
  Field,
  FormGroup,
  FormRow,
  Icon,
  IconButton,
  Menu,
  Segmented,
  Sheet,
  Stack,
  Switch,
  Tile,
} from "@/kit";
import { catalogue, type MediaItem } from "@/media/catalogue";
import { type Aspect, JOB_DEFAULTS, type JobSettings } from "@/media/jobs";

import type { Result } from "./results";

import styles from "./feed.module.css";

export type Mode = "chat" | "imagine";

/** Composer state shared by the bar and its options. */
export function useComposer() {
  const [mode, setMode] = useState<Mode>("imagine");
  const [settings, setSettings] = useState<JobSettings>(JOB_DEFAULTS);
  const [refs, setRefs] = useState<MediaItem[]>([]);
  return { mode, refs, setMode, setRefs, setSettings, settings };
}
export type ComposerState = ReturnType<typeof useComposer>;

const MODELS = { image: ["Flux Dev", "Qwen Image", "Chroma HD"], video: ["Wan 2.2", "LTX Video"] };
const ASPECTS: Aspect[] = ["portrait", "square", "landscape", "wide"];
const COUNTS = [1, 2, 4, 8];
const RECENT = [
  "Amber harbour at dawn, film grain",
  "Velvet canyon at blue hour",
  "Molten orbit, macro",
];
const title = (text: string) => text[0]!.toUpperCase() + text.slice(1);
const choices = <T,>(values: T[], current: T, label: (value: T) => string) =>
  values.map((value) => ({
    icon: value === current ? ("check" as const) : undefined,
    id: String(value),
    label: label(value),
  }));

type OptionsProps = {
  composer: ComposerState;
  live?: { enabled: boolean; onChange: (enabled: boolean) => void };
  onClearTarget?: () => void;
  target?: Result;
};

/** The bar's options, shown while it is expanded: every generation setting one step away. */
export function Options({ composer, live, onClearTarget, target }: OptionsProps) {
  const { mode, refs, setMode, setRefs, setSettings, settings } = composer;
  const [sheet, setSheet] = useState<"advanced" | "refs">();
  const update = (change: Partial<JobSettings>) => setSettings({ ...settings, ...change });

  return (
    <div className={styles.contents} data-nowrap>
      <Segmented
        label="Mode"
        onChange={(next) => setMode(next as Mode)}
        segments={[
          { icon: "imagine", id: "imagine", label: "Imagine" },
          { icon: "chat", id: "chat", label: "Chat" },
        ]}
        value={mode}
      />
      {mode === "chat" ? (
        <Menu
          actions={[{ icon: "check", id: "qwen", label: "Qwen 3 · Can Generate" }]}
          onAction={() => undefined}
        >
          <Button>Qwen 3</Button>
        </Menu>
      ) : (
        <>
          {target && (
            <Button icon="close" onPress={onClearTarget}>
              {`Editing ${target.item?.title}`}
            </Button>
          )}
          <Menu
            actions={[
              ...choices(MODELS.image, settings.model, (model) => model),
              ...choices(MODELS.video, settings.model, (model) => `${model} · Video`).map(
                (action, index) => ({ ...action, section: index === 0 }),
              ),
            ]}
            onAction={(model) =>
              update({ kind: MODELS.video.includes(model) ? "video" : "image", model })
            }
          >
            <Button>{settings.model}</Button>
          </Menu>
          <Menu
            actions={choices(ASPECTS, settings.aspect, title)}
            onAction={(aspect) => update({ aspect: aspect as Aspect })}
          >
            <Button>{title(settings.aspect)}</Button>
          </Menu>
          <Menu
            actions={choices(COUNTS, settings.count, (count) => `${count} at Once`)}
            onAction={(count) => update({ count: Number(count) })}
          >
            <Button>{`×${settings.count}`}</Button>
          </Menu>
          {refs.map((item) => (
            <div className={styles.chip} key={item.id}>
              <Tile
                badge={<Icon name="close" size="small" />}
                item={item}
                label={`Remove reference ${item.title}`}
                onPress={() => setRefs(refs.filter((ref) => ref !== item))}
              />
            </div>
          ))}
          <IconButton icon="attach" label="Add References" onPress={() => setSheet("refs")} />
        </>
      )}
      <IconButton icon="settings" label="More Options" onPress={() => setSheet("advanced")} />
      <ReferenceSheet
        isOpen={sheet === "refs"}
        onClose={() => setSheet(undefined)}
        onPick={(item) => setRefs([...refs, item].slice(-4))}
      />
      <AdvancedSheet
        isOpen={sheet === "advanced"}
        live={live}
        onClose={() => setSheet(undefined)}
      />
    </div>
  );
}

type SheetProps = { isOpen: boolean; onClose: () => void };

function ReferenceSheet({
  isOpen,
  onClose,
  onPick,
}: SheetProps & { onPick: (item: MediaItem) => void }) {
  const pick = (item: MediaItem) => {
    onPick(item);
    onClose();
  };
  return (
    <Sheet
      detents={[0.6, 1]}
      isOpen={isOpen}
      onOpenChange={(open) => !open && onClose()}
      title="References"
    >
      <Stack gap={4}>
        <Stack direction="row" gap={2}>
          <Button icon="plus" onPress={() => pick(catalogue[7]!)}>
            Upload
          </Button>
          <Button icon="attach" onPress={() => pick(catalogue[12]!)}>
            Paste
          </Button>
        </Stack>
        <div className={styles.picker}>
          {catalogue
            .filter((item) => item.kind === "image")
            .slice(0, 24)
            .map((item) => (
              <div className={styles.pick} key={item.id}>
                <Tile
                  badge={null}
                  item={item}
                  label={`Select ${item.title}`}
                  onPress={() => pick(item)}
                />
              </div>
            ))}
        </div>
      </Stack>
    </Sheet>
  );
}

function AdvancedSheet({ isOpen, live, onClose }: SheetProps & Pick<OptionsProps, "live">) {
  const { setPrompt } = useHost();
  return (
    <Sheet
      detents={[0.6, 1]}
      isOpen={isOpen}
      onOpenChange={(open) => !open && onClose()}
      title="More Options"
    >
      <Stack gap={6}>
        {live && (
          <FormGroup footer="Previews start a moment after you stop typing, at lower quality.">
            <Switch isSelected={live.enabled} label="Preview as I Type" onChange={live.onChange} />
          </FormGroup>
        )}
        <FormGroup title="Recent Prompts">
          {RECENT.map((prompt) => (
            <FormRow
              key={prompt}
              label={prompt}
              onPress={() => {
                setPrompt(prompt);
                onClose();
              }}
            />
          ))}
        </FormGroup>
        <FormGroup title="Generation">
          <FormRow detail="More steps, finer detail, slower" label="Steps">
            28
          </FormRow>
          <FormRow detail="Same seed, same result" label="Seed">
            Random
          </FormRow>
          <FormRow label="LoRA">Film Grain · 0.8</FormRow>
          <FormRow label="Preset">Cinematic</FormRow>
          <FormRow detail="About 14 s per image on Radiance" label="Estimate" />
        </FormGroup>
        <Field label="Negative Prompt" placeholder="What to keep out" />
      </Stack>
    </Sheet>
  );
}
