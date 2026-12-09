import { Bookmark, BookmarkCheck, Copy } from "lucide";
import { createSignal, For, Show } from "solid-js";
import type { CivitaiItem } from "studio-web/types";

import { copy } from "../../lib/clipboard";
import {
  useCivitaiBookmark,
  useCivitaiImport,
  useCivitaiInstall,
  useCivitaiModel,
} from "../../queries/browse";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/empty";
import { Icon } from "../../ui/icon";
import { Select } from "../../ui/select";
import { Sheet } from "../../ui/sheet";
import { useImported, USES, type Use } from "./use";

/** A model's page: versions, trigger words, licence, samples and Add to Library. */
export function CivitaiModel(props: { id?: number; saved: boolean; onClose: () => void }) {
  const model = useCivitaiModel(() => props.id),
    data = () => (model.isSuccess ? model.data : undefined),
    install = useCivitaiInstall(),
    bookmark = useCivitaiBookmark();
  const [version, setVersion] = createSignal("");
  const current = () =>
    data()?.modelVersions?.find((v) => v.name === version()) ?? data()?.modelVersions?.[0];
  const licence = () =>
    [
      data()?.allowCommercialUse ? "Commercial use" : "No commercial use",
      data()?.allowDerivatives ? "derivatives allowed" : "no derivatives",
      data()?.allowNoCredit ? "no credit needed" : "credit the creator",
    ].join(" · ");
  return (
    <Sheet
      open={props.id !== undefined}
      onOpenChange={(o) => {
        if (!o) {
          setVersion("");
          props.onClose();
        }
      }}
      title={data()?.name ?? "Model"}
      placement="right"
      tall
    >
      <Show
        when={data()}
        fallback={
          <div class="flex justify-center py-16">
            <Spinner />
          </div>
        }
      >
        {(m) => (
          <div class="flex flex-col gap-4 pb-4 text-sm">
            <p class="text-muted">
              {m().type === "LORA" ? "LoRA" : m().type} by {m().creator?.username}
            </p>
            <div class="flex flex-wrap items-end gap-2">
              <Select
                label="Version"
                class="w-36"
                value={current()?.name ?? ""}
                options={(m().modelVersions ?? []).map((v) => v.name)}
                onChange={setVersion}
              />
              <Button
                disabled={m().installed || install.isPending}
                onClick={() => install.mutate(current()!.id)}
              >
                {m().installed ? "In Library" : install.isPending ? <Spinner /> : "Add to Library"}
              </Button>
              <Button
                variant="tertiary"
                label={props.saved ? "Remove Bookmark" : "Bookmark"}
                onClick={() => bookmark.mutate({ id: m().id, on: !props.saved })}
              >
                <Icon of={props.saved ? BookmarkCheck : Bookmark} />
              </Button>
            </div>
            <Show when={install.data}>
              <p class="text-muted">
                Downloading {install.data!.name}; Library › Files shows its progress.
              </p>
            </Show>
            <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
              <dt class="text-muted">Base</dt>
              <dd>{current()?.baseModel}</dd>
              <dt class="text-muted">Licence</dt>
              <dd>{licence()}</dd>
              <Show when={current()?.trainedWords?.length}>
                <dt class="text-muted">Triggers</dt>
                <dd class="flex flex-wrap gap-1">
                  <For each={current()!.trainedWords}>
                    {(w) => (
                      <button
                        type="button"
                        class="chip chip--default gap-1"
                        onClick={() => copy(w)}
                      >
                        {w}
                        <Icon of={Copy} class="size-3" />
                      </button>
                    )}
                  </For>
                </dd>
              </Show>
            </dl>
            <p class="text-muted">{m().description}</p>
            <div class="grid grid-cols-2 gap-2">
              <For each={current()?.images ?? m().modelVersions?.[0]?.images}>
                {(i) => (
                  <img
                    src={i.thumbnail}
                    alt=""
                    loading="lazy"
                    style={{ "aspect-ratio": `${i.width} / ${i.height}` }}
                    class="w-full rounded-md bg-default object-cover"
                  />
                )}
              </For>
            </div>
          </div>
        )}
      </Show>
    </Sheet>
  );
}

/** A Civitai image: its prompt and settings, reactions, and Import, Animate, Recreate or Reference. */
export function CivitaiMedia(props: { item?: CivitaiItem; onClose: () => void }) {
  const importer = useCivitaiImport(),
    done = useImported();
  const [busy, setBusy] = createSignal<Use>();
  const meta = () =>
    (props.item?.meta ?? {}) as {
      prompt?: string;
      steps?: number;
      cfgScale?: number;
      sampler?: string;
      seed?: number;
    };
  const run = async (use: Use) => {
    setBusy(use);
    try {
      done(await importer.mutate(props.item!.id), use);
    } finally {
      setBusy(undefined);
    }
  };
  return (
    <Sheet
      open={!!props.item}
      onOpenChange={(o) => !o && props.onClose()}
      title={`Image by ${props.item?.username ?? ""}`}
      placement="right"
      tall
    >
      <Show when={props.item}>
        {(m) => (
          <div class="flex flex-col gap-4 pb-4 text-sm">
            <img
              src={m().url}
              alt=""
              class="max-h-[50vh] w-full rounded-md bg-default object-contain"
            />
            <div class="flex flex-wrap gap-1.5">
              <For each={USES}>
                {(u) => (
                  <Button
                    size="sm"
                    variant={u.use === "import" ? "primary" : "tertiary"}
                    disabled={!!busy()}
                    onClick={() => run(u.use)}
                  >
                    {busy() === u.use ? <Spinner /> : u.label}
                  </Button>
                )}
              </For>
            </div>
            <Show when={meta().prompt}>
              <div>
                <p class="mb-1 flex items-center justify-between text-xs text-muted">
                  Prompt
                  <button
                    type="button"
                    class="hover:text-foreground"
                    onClick={() => copy(meta().prompt!)}
                  >
                    Copy
                  </button>
                </p>
                <p>{meta().prompt}</p>
              </div>
            </Show>
            <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 tabular-nums">
              <dt class="text-muted">Base</dt>
              <dd>{m().baseModel}</dd>
              <dt class="text-muted">Steps</dt>
              <dd>{meta().steps}</dd>
              <dt class="text-muted">Guidance</dt>
              <dd>{meta().cfgScale}</dd>
              <dt class="text-muted">Sampler</dt>
              <dd>{meta().sampler}</dd>
              <dt class="text-muted">Seed</dt>
              <dd>{meta().seed}</dd>
              <dt class="text-muted">Reactions</dt>
              <dd>
                {m().stats?.likeCount} likes · {m().stats?.heartCount} hearts ·{" "}
                {m().stats?.commentCount} comments
              </dd>
            </dl>
          </div>
        )}
      </Show>
    </Sheet>
  );
}
