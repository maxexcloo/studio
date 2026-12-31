import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";

import type { CivitaiItem } from "../../api/types.gen";
import { useMe } from "../../queries/account/settings";
import { ready } from "../../queries/client/client";
import { useSubmit } from "../../queries/jobs/jobs";
import { useCharacters } from "../../queries/media/characters";
import { useAssistantModel } from "../../queries/models/assistant";
import { offered, useMediaModels } from "../../queries/models/models";
import { Button } from "../../ui/buttons/button";
import { Select } from "../../ui/fields/select";
import { SwitchRow } from "../../ui/fields/switch";
import { DialogFooter } from "../../ui/layers/modal";
import { Sheet } from "../../ui/layers/sheet";
import { ErrorMessage } from "../../ui/marks/error-message";
import { toast } from "../../ui/notices/toast";
import { Row } from "../../ui/rows/row";
import { ModelSelect } from "../models/model-select";
import { cloning, isModel, refsOf, setCloning, useInstalls, withMade } from "./civitai-actions";
import type { Mine } from "./civitai-mine";
import { cloneLoras, cloneRequest, recast, type CloneLora } from "./clone-plan";
import {
  importCivitaiMedia,
  useCancelCivitaiRun,
  useCivitaiMetadata,
  useCivitaiResources,
  useCivitaiRuns,
  useCivitaiRunWhenReady,
} from "./queries";

type CloneProps = { item: CivitaiItem; mine: Mine };

/** The sheet `setCloning` opens, over whatever asked for it. */
export const CloneHost = (props: { mine: Mine }) => (
  <Show when={cloning()} keyed>
    {(item) => <CloneSheet item={item} mine={props.mine} onClose={() => setCloning(undefined)} />}
  </Show>
);

/** An item's run that waits for its LoRAs, or why it can't start. */
export function WaitingRun(props: { id: number }) {
  const installs = useInstalls();
  const runs = useCivitaiRuns(installs);
  const cancel = useCancelCivitaiRun();
  const own = () => (ready(runs) ?? []).filter((r) => r.media === props.id);
  return (
    <For each={own()} keyed={(r) => r.id}>
      {(run) => (
        <div class="flex items-center justify-between gap-2 text-sm">
          <span class={run().error ? "text-danger" : "text-muted"}>
            {run().error ||
              ((run().loras?.length ?? 0) > 1
                ? "Starts once its LoRAs install"
                : "Starts once its LoRA installs")}
          </span>
          <Button
            size="sm"
            variant="ghost"
            pending={cancel.isPending}
            onClick={() => void cancel.mutate(run().id).catch(() => {})}
          >
            {run().error ? "Dismiss" : "Cancel"}
          </Button>
        </div>
      )}
    </For>
  );
}

/** Clone: makes an item again here in one go, showing first what stands in for its model and LoRAs. */
function CloneSheet(props: CloneProps & { onClose: () => void }) {
  const kind = () => (props.item.kind === "video" ? "video" : "image");
  const read = useCivitaiMetadata(() => props.item.id);
  const item = () => withMade(props.item, ready(read)?.metadata);
  const made = () => item().generation;
  const named = useCivitaiResources(() => refsOf(item()));
  const models = useMediaModels(),
    me = useMe(),
    characters = useCharacters(),
    installs = useInstalls(),
    submit = useSubmit(),
    writer = useAssistantModel(),
    whenReady = useCivitaiRunWhenReady();
  const [picked, setPicked] = createSignal<string>();
  const [off, setOff] = createSignal<ReadonlySet<string>>(new Set());
  const [person, setPerson] = createSignal("");
  const [error, setError] = createSignal("");
  const [writing, setWriting] = createSignal(false);
  // Closing the sheet stops a prompt still being written, so nothing starts after it.
  const closed = new AbortController();
  onCleanup(() => closed.abort());
  const used = () => ready(named) ?? [];
  const loras = createMemo(() => cloneLoras(made(), used(), props.mine.loras()));
  // The model that made it where Studio runs it, else one that takes its LoRAs or its base model.
  const same = () => used().flatMap((u) => props.mine.serving(u.modelId, kind()) ?? [])[0];
  const suited = () => [
    ...(same() ? [same()!] : []),
    ...[...loras().map((l) => l.base), props.item.baseModel ?? ""].flatMap((base) =>
      base ? props.mine.takers(base, kind()).map((t) => t.id) : [],
    ),
  ];
  const list = () => offered(models.loaded(kind()), ...suited(), picked()).filter((m) => !m.cloud);
  const suggested = () => suited().find((id) => list().some((m) => m.id === id));
  const model = () => list().find((m) => m.id === (picked() ?? suggested()));
  const theirs = () =>
    used().find((u) => isModel(u.type))?.name ?? made()?.model ?? props.item.baseModel;

  /** Why a LoRA is left out, if it is. */
  const without = (l: CloneLora) => {
    const m = model();
    if (me.data?.access.features?.loras === false) return "Your account can't use LoRAs";
    const runs = () => props.mine.takers(l.base, kind()).some((t) => t.id === m?.id);
    if (m && (!m.caps.loras || (l.base && !runs()))) return `Won't run on ${m.name}`;
    if (l.installed) return undefined;
    if (!l.version) return "Not listed by Civitai";
    return installs() ? undefined : "Not installed";
  };
  const taken = () => loras().filter((l) => !without(l) && !off().has(l.key));
  const missing = () => taken().filter((l) => !l.installed);
  const character = () => (ready(characters) ?? []).find((c) => String(c.id) === person());

  const run = async () => {
    const m = model(),
      installing = missing();
    if (!m) return;
    setError("");
    const c = character();
    const request = cloneRequest(item(), m, taken(), m.id === same(), c);
    const posted = cloneRequest(item(), m, [], false).prompt;
    try {
      if (c?.appearance.trim() && posted && me.data?.access.features?.promptAssistant) {
        setWriting(true);
        request.prompt = await recast(c, posted, m.id, writer(), closed.signal);
      }
      if (installing.length) {
        await whenReady.mutate({
          kind: kind(),
          loras: installing.map((l) => ({
            version: l.version!,
            strength: l.strength,
            triggers: l.triggers,
          })),
          media: props.item.id,
          model: m.id,
          request,
        });
        toast.success(
          installing.length === 1
            ? "Starts once its LoRA installs"
            : `Starts once its ${installing.length} LoRAs install`,
        );
      } else {
        await submit.mutate({ kind: kind(), model: m.id, provider: "radiance", request });
        toast.success("Added to Activity");
      }
      // Kept beside what it inspired, as Recreate in Composer keeps it.
      if (!props.item.mediaId) void importCivitaiMedia(props.item.id).catch(() => {});
      // Another item's may be open by now.
      if (!closed.signal.aborted) props.onClose();
    } catch (e) {
      if (!closed.signal.aborted) setError((e as Error).message);
    } finally {
      setWriting(false);
    }
  };
  return (
    <Sheet
      open
      onOpenChange={(open) => !open && props.onClose()}
      title="Clone"
      placement="right"
      footer={
        <DialogFooter>
          <Button variant="secondary" onClick={props.onClose}>
            Cancel
          </Button>
          <Button
            variant="accent"
            disabled={!model() || named.fetchStatus === "fetching"}
            pending={writing() || submit.isPending || whenReady.isPending}
            onClick={() => void run()}
          >
            {missing().length ? "Generate When Ready" : "Generate"}
          </Button>
        </DialogFooter>
      }
    >
      <div class="divide-y divide-separator">
        <Row label="Model" hint={theirs() && `Made with ${theirs()}`} stack>
          <ModelSelect
            label="Model"
            models={list()}
            value={model()?.id}
            unset="Choose a Model"
            onChange={setPicked}
          />
        </Row>
        <For each={loras()} keyed={(l) => l.key}>
          {(l) => (
            <SwitchRow
              label={l().name}
              hint={without(l()) ?? (l().installed ? "Installed" : "Installs first")}
              checked={!without(l()) && !off().has(l().key)}
              disabled={!!without(l())}
              onChange={(on) =>
                setOff((all) => {
                  const next = new Set(all);
                  if (on) next.delete(l().key);
                  else next.add(l().key);
                  return next;
                })
              }
            />
          )}
        </For>
        <Show when={ready(characters)?.length}>
          <Row label="Character" hint="Puts one of your characters in it" stack>
            <Select
              label="Character"
              hideLabel
              value={person()}
              onChange={setPerson}
              options={[
                { value: "", label: "As Posted" },
                ...(ready(characters) ?? []).map((c) => ({ value: String(c.id), label: c.name })),
              ]}
            />
          </Row>
        </Show>
      </div>
      <Show when={error()}>
        <ErrorMessage>{error()}</ErrorMessage>
      </Show>
    </Sheet>
  );
}
