import { useHost } from "@/core";
import { Button, FormGroup, FormRow, Stack, ThumbnailStrip } from "@/kit";
import type { MediaItem } from "@/media/catalogue";

import { editsOf, generationOf, lineageOf, settingsOf } from "./data";

import styles from "./Details.module.css";

type DetailsProps = {
  item: MediaItem;
  /** Leaves the viewer for another space. */
  onLeave: () => void;
  onSelect: (item: MediaItem) => void;
  /** Shows the set and versions strips. */
  strips: boolean;
};

/** Prompt, model, settings, the set it came from, what it was made from and what was made from it. */
export function Details({ item, onLeave, onSelect, strips }: DetailsProps) {
  const host = useHost();
  const generation = generationOf(item);
  const lineage = lineageOf(item);
  const edits = editsOf(item);

  const pick = (list: MediaItem[], position: number) => {
    const next = list[position];
    if (next) onSelect(next);
  };
  const reuse = () => {
    host.setPrompt(generation.prompt, "imagine");
    onLeave();
    host.go("imagine");
  };

  return (
    <Stack gap={6}>
      <Stack gap={3}>
        <p className={styles.prompt}>{generation.prompt}</p>
        <Stack direction="row" gap={2} wrap>
          <Button onPress={reuse}>Use Prompt</Button>
          <Button
            onPress={() => void navigator.clipboard?.writeText(generation.prompt)}
            variant="plain"
          >
            Copy
          </Button>
        </Stack>
      </Stack>
      {strips && generation.items.length > 1 && (
        <FormGroup title={`This Set · ${generation.items.length} Results`}>
          <div className={styles.strip}>
            <ThumbnailStrip
              index={generation.items.indexOf(item)}
              items={generation.items}
              label="Set"
              onIndexChange={(position) => pick(generation.items, position)}
            />
          </div>
        </FormGroup>
      )}
      {strips && (lineage.length > 0 || edits.length > 0) && (
        <FormGroup title="Versions">
          {lineage.length > 0 && <FormRow detail="Made from these, oldest first" label="Lineage" />}
          {lineage.length > 0 && (
            <div className={styles.strip}>
              <ThumbnailStrip
                index={-1}
                items={lineage}
                label="Lineage"
                onIndexChange={(position) => pick(lineage, position)}
              />
            </div>
          )}
          {edits.length > 0 && (
            <FormRow detail="Iterations, edits and animations of this" label="Made From This" />
          )}
          {edits.length > 0 && (
            <div className={styles.strip}>
              <ThumbnailStrip
                index={-1}
                items={edits}
                label="Made From This"
                onIndexChange={(position) => pick(edits, position)}
              />
            </div>
          )}
        </FormGroup>
      )}
      <FormGroup title="Settings">
        {settingsOf(item).map((row) => (
          <FormRow key={row.id} label={row.label}>
            <span className={styles.value}>{row.value}</span>
          </FormRow>
        ))}
      </FormGroup>
    </Stack>
  );
}
