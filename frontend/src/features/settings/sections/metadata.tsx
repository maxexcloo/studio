import { useNormalise } from "../../../queries/admin";
import { Button } from "../../../ui/button";
import { Group, Preview } from "../../../ui/group";
import { Row } from "../../../ui/row";

const n = (v: number) => v.toLocaleString("en-AU");

/**
 * Normalise Metadata: what stored data names that no longer exists, and what each maps to where
 * exactly one current model, LoRA, guide or template matches. Studio applies it itself whenever the
 * catalogue changes; Preview changes nothing. Each run says what it found on its own row, the
 * names behind Show More.
 */
export default function Metadata() {
  const normalise = useNormalise();
  /** What the last run of this kind found, in its row's hint. */
  const found = (applied: boolean) => {
    const r = normalise.data;
    if (r?.applied !== applied) return undefined;
    return `${applied ? "Mapped" : "Would map"} ${n(r.mapped?.length ?? 0)} · ${n(r.orphaned?.length ?? 0)} left orphaned`;
  };
  const running = (apply: boolean) => normalise.isPending && normalise.variables === apply;
  return (
    <Group title="Orphaned Metadata">
      <Row
        label="Preview"
        hint={found(false) ?? "Lists what would change, without changing anything."}
      >
        <Button
          size="sm"
          variant="secondary"
          aria-label="Run Preview"
          pending={running(false)}
          disabled={normalise.isPending}
          onClick={() => normalise.mutate(false)}
        >
          Run
        </Button>
      </Row>
      <Row
        label="Normalise"
        hint={
          found(true) ??
          "Maps what no longer exists to its one current match. Studio does this itself when models change."
        }
      >
        <Button
          size="sm"
          variant="secondary"
          aria-label="Run Normalise"
          pending={running(true)}
          disabled={normalise.isPending}
          onClick={() => normalise.mutate(true)}
        >
          Run
        </Button>
      </Row>
      <Preview
        items={[...(normalise.data?.mapped ?? []), ...(normalise.data?.orphaned ?? [])]}
        limit={0}
      >
        {(r) => (
          <Row dense label={`${r.kind[0]!.toUpperCase()}${r.kind.slice(1)} · ${n(r.rows)}`}>
            <span class="font-mono">{r.to ? `${r.from} → ${r.to}` : r.from}</span>
          </Row>
        )}
      </Preview>
    </Group>
  );
}
