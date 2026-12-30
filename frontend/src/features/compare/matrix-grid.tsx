import { type Component, createSignal, For, Show } from "solid-js";

import { count } from "../../lib/values/format";
import { useModelName } from "../../queries/models/models";
import { Button } from "../../ui/buttons/button";
import { Switch } from "../../ui/fields/switch";
import type { Side } from "../viewer/compare/compare-sides";
import type { Matrix } from "./grid";

/**
 * A comparison's prompts against its models, which scrolls both ways under the models' names. After
 * a scout round each model has a Keep switch, and Run Remaining makes the rest of those kept.
 */
export function MatrixGrid(props: {
  matrix: Matrix;
  /** Makes the rest of the models kept, or with none drops all that waits; absent where it can't. */
  onContinue?: (models: string[]) => Promise<unknown>;
  cell: Component<{ side: Side }>;
}) {
  const modelName = useModelName();
  const [dropped, setDropped] = createSignal<ReadonlySet<string>>(new Set());
  const [sending, setSending] = createSignal(false);
  const waiting = () => props.matrix.models.filter((m) => props.matrix.held[m]);
  const kept = () => waiting().filter((m) => !dropped().has(m));
  const left = () =>
    kept()
      .map((m) => props.matrix.held[m]!)
      .reduce((n, held) => n + held, 0);
  /** Held images of a model being dropped. */
  const gone = (cell: Side[]) =>
    cell.some((s) => s.variant.status === "held" && dropped().has(s.variant.model));
  const send = (models: string[]) => {
    setSending(true);
    void props.onContinue!(models)
      .catch(() => {})
      .finally(() => setSending(false));
  };
  return (
    <div class="min-w-fit space-y-2 p-1">
      <Show when={props.onContinue && waiting().length}>
        <div
          role="group"
          aria-label="Scout Round"
          class="sticky left-1 flex w-[calc(100cqw-0.5rem)] flex-wrap items-center justify-between gap-2 rounded-field bg-field px-3 py-2 text-sm"
        >
          <span>Keep the models worth more images, then run the rest.</span>
          <div class="flex gap-2">
            <Button size="sm" variant="secondary" disabled={sending()} onClick={() => send([])}>
              Stop Here
            </Button>
            <Button
              size="sm"
              variant="accent"
              disabled={!left()}
              pending={sending()}
              onClick={() => send(kept())}
            >
              {left() ? `Run Remaining · ${count(left(), "Image")}` : "Run Remaining"}
            </Button>
          </div>
        </div>
      </Show>
      <div
        class="grid gap-2"
        style={{
          "grid-template-columns": `repeat(${props.matrix.models.length}, minmax(10rem, 1fr))`,
        }}
      >
        <For each={props.matrix.models}>
          {(m) => (
            <div class="sticky top-0 z-2 flex min-h-11 min-w-0 items-center justify-between gap-2 bg-background text-sm font-medium">
              <span class="truncate">{modelName(m)}</span>
              <Show when={props.onContinue && props.matrix.held[m]}>
                <Switch
                  label={`Keep ${modelName(m)}`}
                  checked={!dropped().has(m)}
                  onChange={(on) =>
                    setDropped((all) => {
                      const next = new Set(all);
                      if (on) next.delete(m);
                      else next.add(m);
                      return next;
                    })
                  }
                />
              </Show>
            </div>
          )}
        </For>
        <For each={props.matrix.rows} keyed={(r) => r.key}>
          {(row) => (
            <>
              <p class="sticky left-1 col-span-full w-[calc(100cqw-0.5rem)] truncate pt-2 text-xs text-muted">
                <span class="font-medium text-foreground">{row().name}</span> {row().prompt}
              </p>
              <For each={row().cells} keyed={false}>
                {(cell) => (
                  <div class={["min-w-0 space-y-2", { "opacity-50": gone(cell()) }]}>
                    <For each={cell()} keyed={(s) => s.key}>
                      {(s) => <props.cell side={s()} />}
                    </For>
                  </div>
                )}
              </For>
            </>
          )}
        </For>
      </div>
    </div>
  );
}
