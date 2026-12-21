import { For, Show } from "solid-js";

import { useNormalise } from "../../../queries/admin";
import { Button } from "../../../ui/button";
import { Group, ListFooter } from "../../../ui/group";
import { Row } from "../../../ui/row";

const n = (v: number) => v.toLocaleString("en-AU");

/**
 * Normalise Metadata: what stored data names that no longer exists, and what each maps to where
 * exactly one current model, LoRA, guide or template matches. Studio applies it itself whenever the
 * catalogue changes; Preview changes nothing.
 */
export default function Metadata() {
  const normalise = useNormalise();
  const rows = (list: { kind: string; from: string; to?: string; rows: number }[] | null) => (
    <For each={list ?? []} keyed={(r) => `${r.kind} ${r.from}`}>
      {(r) => (
        <Row dense label={`${r().kind[0]!.toUpperCase()}${r().kind.slice(1)} · ${n(r().rows)}`}>
          <span class="font-mono">{r().to ? `${r().from} → ${r().to}` : r().from}</span>
        </Row>
      )}
    </For>
  );
  return (
    <Group
      title="Orphaned Metadata"
      hint="Maps what no longer exists to the one model, LoRA, guide or template that matches it; the rest keep their ID. Studio does this itself whenever Radiance's models change."
    >
      <Show
        when={normalise.data}
        fallback={
          <Row
            label="Not Checked"
            hint="Preview lists what would change; nothing does until Normalise."
          />
        }
      >
        {(r) => (
          <>
            <Row
              label={r().applied ? "Mapped" : "Would Map"}
              hint={r().mapped?.length ? undefined : "Nothing"}
            />
            {rows(r().mapped)}
            <Row label="Left Orphaned" hint={r().orphaned?.length ? undefined : "Nothing"} />
            {rows(r().orphaned)}
          </>
        )}
      </Show>
      <ListFooter
        action={
          <>
            <Button
              size="sm"
              variant="ghost"
              disabled={normalise.isPending}
              onClick={() => normalise.mutate(false)}
            >
              Preview
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={normalise.isPending}
              onClick={() => normalise.mutate(true)}
            >
              Normalise
            </Button>
          </>
        }
      />
    </Group>
  );
}
