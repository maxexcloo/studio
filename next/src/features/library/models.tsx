import { Copy, Download } from "lucide";
import { createSignal, For, Show } from "solid-js";

import {
  useDownload,
  useDuplicates,
  useLibraryItems,
  useLibraryModels,
  useMerge,
  useRadianceAction,
  type RadianceModel,
} from "../../queries/library";
import { Button } from "../../ui/button";
import { Confirm } from "../../ui/confirm";
import { Icon } from "../../ui/icon";
import { Modal } from "../../ui/modal";
import { blank, openEditor } from "./editor";
import { Heading, Pending, RecordRow, Rows, Toolbar } from "./parts";

/** Statuses get colour only when they need attention; Ready and Installed stay plain. */
const STATUS: Record<string, [string, string]> = {
  loading: ["Loading", "chip--warning"],
  missing: ["Not Downloaded", "chip--warning"],
  parked: ["Parked", "chip--default"],
  failed: ["Failed", "chip--danger"],
};

/** Models: Radiance's models with their status, use and guide; admins load, park and pin them. */
export function Models() {
  const [q, setQ] = createSignal("");
  const [removing, setRemoving] = createSignal<RadianceModel>();
  const [card, setCard] = createSignal<RadianceModel>();
  const [dupes, setDupes] = createSignal(false);
  const models = useLibraryModels();
  const guides = useLibraryItems(() => "guide");
  const act = useRadianceAction();
  const download = useDownload();
  const shown = () =>
    (models.data ?? []).filter((m) =>
      `${m.title} ${m.family} ${m.name}`.toLowerCase().includes(q().toLowerCase()),
    );
  const missing = () => (models.data ?? []).filter((m) => m.status === "missing");
  const guideOf = (m: RadianceModel) => guides.data?.find((g) => g.id === m.guide);
  return (
    <>
      <Toolbar q={q()} onQ={setQ} noun="models">
        <Button variant="secondary" onClick={() => setDupes(true)}>
          <Icon of={Copy} class="size-4" />
          Duplicates
        </Button>
        <Show when={missing().length}>
          <Button
            variant="secondary"
            onClick={() =>
              missing().forEach((m) =>
                download.mutate({
                  url: `https://huggingface.co/${m.name}`,
                  directory: "diffusion_models",
                  name: `${m.name}.safetensors`,
                }),
              )
            }
          >
            <Icon of={Download} class="size-4" />
            Download All
          </Button>
        </Show>
      </Toolbar>
      <Pending directories={["diffusion_models"]} />
      <Heading>{shown().length} Models</Heading>
      <Rows>
        <For each={shown()}>
          {(m) => (
            <RecordRow
              name={m.title}
              flags={[...(m.failing ? ["Failing"] : []), ...(m.pinned ? ["Pinned"] : [])]}
              meta={`${m.type} · ${m.family}${guideOf(m) ? ` · ${guideOf(m)!.name}` : ""} · ${m.used} in 30 days`}
              onOpen={() => setCard(m)}
              trailing={
                <Show when={STATUS[m.status]}>
                  {(s) => <span class={["chip chip--sm shrink-0", s()[1]]}>{s()[0]}</span>}
                </Show>
              }
              menu={[
                {
                  label: "Guide…",
                  onSelect: () =>
                    openEditor(
                      guideOf(m)
                        ? { entry: guideOf(m)! }
                        : {
                            entry: {
                              ...blank("guide"),
                              name: `${m.title} Guide`,
                              data: { text: "", models: [m.name] },
                            },
                            isNew: true,
                          },
                    ),
                },
                {
                  label: "Load",
                  divider: true,
                  disabled: m.status === "ready" || m.status === "missing",
                  onSelect: () => act.mutate({ name: m.name, action: "load" }),
                },
                {
                  label: "Park",
                  disabled: m.status !== "ready",
                  onSelect: () => act.mutate({ name: m.name, action: "park" }),
                },
                {
                  label: "Unload",
                  disabled: m.status === "installed" || m.status === "missing",
                  onSelect: () => act.mutate({ name: m.name, action: "unload" }),
                },
                {
                  label: m.pinned ? "Unpin" : "Pin",
                  onSelect: () => act.mutate({ name: m.name, action: "pin" }),
                },
                { label: "Edit Radiance…", divider: true, onSelect: () => setCard(m) },
                { label: "Remove from Radiance…", danger: true, onSelect: () => setRemoving(m) },
              ]}
            />
          )}
        </For>
      </Rows>
      <Show when={card()}>
        {(m) => (
          <Modal
            open
            onOpenChange={() => setCard(undefined)}
            title={m().title}
            class="w-[min(30rem,calc(100vw-2rem))]"
          >
            <div class="space-y-3 px-6 pb-5 text-sm">
              <p class="text-muted">
                Radiance's card for this model. Radiance owns it; Studio shows it as it is.
              </p>
              <pre class="max-h-72 overflow-auto rounded-md bg-default p-3 text-xs">
                {JSON.stringify(m(), null, 2)}
              </pre>
              <div class="flex justify-end">
                <Button onClick={() => setCard(undefined)}>Done</Button>
              </div>
            </div>
          </Modal>
        )}
      </Show>
      <Confirm
        open={!!removing()}
        onOpenChange={() => setRemoving(undefined)}
        title="Remove from Radiance"
        action="Remove"
        danger
        onConfirm={() => act.mutate({ name: removing()!.name, action: "remove" })}
      >
        <p>Radiance stops offering {removing()?.title}. Its file stays in Files.</p>
      </Confirm>
      <Show when={dupes()}>
        <Duplicates onClose={() => setDupes(false)} />
      </Show>
    </>
  );
}

function Duplicates(props: { onClose: () => void }) {
  const dupes = useDuplicates(() => "model");
  const merge = useMerge();
  const groups = () => Object.entries(dupes.data ?? {});
  return (
    <Modal
      open
      onOpenChange={() => props.onClose()}
      title="Duplicates"
      class="w-[min(30rem,calc(100vw-2rem))]"
    >
      <div class="space-y-3 px-6 pb-5">
        <For each={groups()} fallback={<p class="text-sm text-muted">No duplicates.</p>}>
          {([name, list]) => (
            <Rows>
              <div class="flex min-h-13 items-center gap-3 py-2">
                <div class="min-w-0 flex-1">
                  <p class="text-sm">{name}</p>
                  <p class="truncate text-xs text-muted">{list?.map((e) => e.id).join(", ")}</p>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() =>
                    merge.mutate({
                      kind: "model",
                      target: { id: list![0].id, version: list![0].version },
                      sources: list!.slice(1).map((e) => ({ id: e.id, version: e.version })),
                    })
                  }
                >
                  Merge
                </Button>
              </div>
            </Rows>
          )}
        </For>
      </div>
    </Modal>
  );
}
