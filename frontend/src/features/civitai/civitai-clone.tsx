import { CopyPlus } from "lucide";
import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";

import type { CivitaiItem } from "../../api/types.gen";
import { useCharacters } from "../../queries/characters";
import {
  importCivitaiMedia,
  useCancelCivitaiRun,
  useCivitaiResources,
  useCivitaiRuns,
  useCivitaiRunWhenReady,
} from "../../queries/civitai";
import { ready } from "../../queries/client";
import { useAssistantModel } from "../../queries/composer";
import { useSubmit } from "../../queries/jobs";
import { offered, useMediaModels } from "../../queries/models";
import { hasPlugin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { ErrorMessage } from "../../ui/error-message";
import { Icon } from "../../ui/icon";
import { DialogFooter } from "../../ui/modal";
import { Row } from "../../ui/row";
import { Select } from "../../ui/select";
import { Sheet } from "../../ui/sheet";
import { SwitchRow } from "../../ui/switch";
import { toast } from "../../ui/toast";
import { ModelSelect } from "../settings/model-select";
import { cloning, refsOf, setCloning, useInstalls } from "./civitai-actions";
import type { Mine } from "./civitai-mine";
import { cloneLoras, cloneRequest, recast, type CloneLora } from "./clone-plan";

type CloneProps = { item: CivitaiItem; mine: Mine };

/** The sheet `setCloning` opens, over whatever asked for it. */
export const CloneHost = (props: { mine: Mine }) => (
  <Show when={cloning()} keyed>
    {(item) => <CloneSheet item={item} mine={props.mine} onClose={() => setCloning(undefined)} />}
  </Show>
);

/** Clone: makes an item again here in one go, showing first what stands in for its model and LoRAs. */
export function Clone(props: { item: CivitaiItem }) {
  return (
    <>
      <Waiting id={props.item.id} />
      <Button variant="secondary" class="w-full" onClick={() => setCloning(props.item)}>
        <Icon of={CopyPlus} />
        Clone…
      </Button>
    </>
  );
}

/** An item's run that waits for its LoRAs, or why it can't start. */
function Waiting(props: { id: number }) {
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

function CloneSheet(props: CloneProps & { onClose: () => void }) {
  const kind = () => (props.item.kind === "video" ? "video" : "image");
  const made = () => props.item.generation;
  const named = useCivitaiResources(() => refsOf(props.item));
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
  const same = () => used().flatMap((u) => props.mine.serving(u.modelId) ?? [])[0];
  const suited = () => [
    ...(same() ? [same()!] : []),
    ...[...loras().map((l) => l.base), props.item.baseModel ?? ""].flatMap((base) =>
      base ? props.mine.takers(base).map((t) => t.id) : [],
    ),
  ];
  const list = () => offered(models.loaded(kind()), ...suited(), picked()).filter((m) => !m.cloud);
  const suggested = () => suited().find((id) => list().some((m) => m.id === id));
  const model = () => list().find((m) => m.id === (picked() ?? suggested()));
  const theirs = () =>
    used().find((u) => /^(checkpoint|model)$/i.test(u.type))?.name ??
    made()?.model ??
    props.item.baseModel;

  /** Why a LoRA is left out, if it is. */
  const without = (l: CloneLora) => {
    const m = model();
    if (me.data?.access.features?.loras === false) return "Your account can't use LoRAs";
    if (m && (!m.caps.loras || (l.base && !props.mine.takers(l.base).some((t) => t.id === m.id))))
      return `Won't run on ${m.name}`;
    if (l.installed) return undefined;
    if (!l.version) return "Not listed by Civitai";
    return installs() ? undefined : "Not installed";
  };
  const taken = () => loras().filter((l) => !without(l) && !off().has(l.key));
  const missing = () => taken().filter((l) => !l.installed);
  const character = () => (ready(characters) ?? []).find((c) => String(c.id) === person());

  const run = async () => {
    const m = model();
    if (!m) return;
    setError("");
    const c = character();
    const request = cloneRequest(props.item, m, taken(), m.id === same(), c);
    const posted = cloneRequest(props.item, m, [], false).prompt;
    try {
      if (
        c?.appearance.trim() &&
        posted &&
        hasPlugin(me, "chat") &&
        me.data?.access.features?.promptAssistant
      ) {
        setWriting(true);
        request.prompt = await recast(c, posted, m.id, writer(), closed.signal);
      }
      if (missing().length) {
        await whenReady.mutate({
          kind: kind(),
          loras: missing().map((l) => ({
            version: l.version!,
            strength: l.strength,
            triggers: l.triggers,
          })),
          media: props.item.id,
          model: m.id,
          request,
        });
        toast.success(
          missing().length === 1
            ? "Starts once its LoRA installs"
            : `Starts once its ${missing().length} LoRAs install`,
        );
      } else {
        await submit.mutate({ kind: kind(), model: m.id, provider: "radiance", request });
        toast.success("Added to Activity");
      }
      // Kept beside what it inspired, as Recreate in Composer keeps it.
      if (!props.item.mediaId) void importCivitaiMedia(props.item.id).catch(() => {});
      props.onClose();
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
