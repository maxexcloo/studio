import { Ban, Ellipsis, Plus, X } from "lucide";
import { createSignal, For, Show, untrack } from "solid-js";
import type { TasteRef, TasteSide, TasteTrait } from "studio-web/types";

import { useLoras } from "../../queries/library";
import { modelName, useModels } from "../../queries/models";
import { useSaveTaste, useTaste, useTasteAction } from "../../queries/taste";
import { Button } from "../../ui/button";
import { Chips } from "../../ui/chips";
import { Confirm } from "../../ui/confirm";
import { Icon } from "../../ui/icon";
import { Menu } from "../../ui/menu";
import { TextArea } from "../../ui/text-field";
import { Group, Row } from "../settings/form";

const AREAS: [string, string][] = [
  ["chat", "Chats"],
  ["dream", "Dream"],
  ["prompts", "Prompt Writing"],
  ["suggestions", "Suggestions"],
];
const SHAPES = ["1:1", "2:3", "3:2", "9:16", "16:9"];
const KIND: Record<string, string> = { lora: "LoRA", model: "Model", shape: "Shape", word: "Word" };

/** Taste: what you like and dislike in your words, where Studio uses it, and what it learnt from your ratings. */
export default function Taste() {
  const taste = useTaste();
  const save = useSaveTaste();
  const action = useTasteAction();
  const [confirm, setConfirm] = createSignal<"reset" | "clear">();
  const prefs = () => taste.data!.preferences;
  const addRef = (side: "likes" | "dislikes", ref: TasteRef) => {
    const s = prefs()[side];
    if (!s.refs?.some((r) => r.kind === ref.kind && r.id === ref.id))
      save.mutate({ [side]: { ...s, refs: [...(s.refs ?? []), ref] } });
  };
  return (
    <Show when={taste.data}>
      <Side
        title="Likes"
        side={prefs().likes}
        placeholder="Soft natural light, coastlines, film photography…"
        onSave={(likes) => save.mutate({ likes })}
      />
      <Side
        title="Dislikes"
        side={prefs().dislikes}
        placeholder="Oversaturated colour, text in images…"
        onSave={(dislikes) => save.mutate({ dislikes })}
      />
      <Group title="Use My Taste In">
        <div class="py-4">
          <Chips
            label="Use my taste in"
            options={AREAS.map(([, l]) => l)}
            value={AREAS.filter(([a]) => prefs().areas?.includes(a)).map(([, l]) => l)}
            onChange={(labels) =>
              save.mutate({ areas: AREAS.filter(([, l]) => labels.includes(l)).map(([a]) => a) })
            }
          />
        </div>
      </Group>
      <Learnt
        traits={taste.data!.learnt.liked ?? []}
        title="Learnt From Your Ratings"
        hint={taste.data!.learnt.summary || "Star and hide a few results, then Refresh."}
        samples={taste.data!.learnt.samples}
        onAdd={(t) => addRef("likes", { kind: t.kind, id: t.name })}
      />
      <Learnt
        traits={taste.data!.learnt.disliked ?? []}
        title="Leans Away From"
        onAdd={(t) => addRef("dislikes", { kind: t.kind, id: t.name, never: true })}
      />
      <KeepRates />
      <div class="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          disabled={action.isPending}
          onClick={() => action.mutate("refresh")}
        >
          Refresh
        </Button>
        <Button variant="tertiary" onClick={() => setConfirm("reset")}>
          Reset Learnt Taste
        </Button>
        <Button variant="danger" onClick={() => setConfirm("clear")}>
          Clear Taste Profile
        </Button>
      </div>
      <Confirm
        open={!!confirm()}
        onOpenChange={() => setConfirm(undefined)}
        title={confirm() === "clear" ? "Clear Taste Profile" : "Reset Learnt Taste"}
        action={confirm() === "clear" ? "Clear" : "Reset"}
        danger
        onConfirm={() => action.mutate(confirm()!)}
      >
        <p>
          {confirm() === "clear"
            ? "Your likes, dislikes and everything learnt go. Your ratings stay."
            : "Studio forgets what it learnt and starts again from your next ratings."}
        </p>
      </Confirm>
    </Show>
  );
}

/** One side's free text, saved as you type, and the models, LoRAs and shapes added to it. */
function Side(props: {
  title: string;
  side: TasteSide;
  placeholder: string;
  onSave: (side: TasteSide) => void;
}) {
  const models = useModels();
  const loras = useLoras();
  // The profile seeds the text; typing stays local so a save landing mid-word can't rewind it.
  const [text, setText] = createSignal(untrack(() => props.side.text));
  let timer = 0;
  const type = (v: string) => {
    setText(v);
    clearTimeout(timer);
    timer = window.setTimeout(() => props.onSave({ ...props.side, text: v }), 500);
  };
  const refs = () => props.side.refs ?? [];
  const add = (ref: TasteRef) =>
    props.onSave({ ...props.side, text: text(), refs: [...refs(), ref] });
  const label = (r: TasteRef) => (r.kind === "model" ? modelName(models.data, r.id) : r.id);
  return (
    <Group title={props.title}>
      <div class="space-y-3 py-3">
        <TextArea
          label={props.title}
          value={text()}
          onChange={type}
          placeholder={props.placeholder}
          rows={2}
          class="text-base md:text-sm"
        />
        <div class="flex flex-wrap items-center gap-2">
          <For each={refs()}>
            {(r) => (
              <span class="chip chip--md chip--default gap-1">
                <Show when={r.never}>
                  <Icon of={Ban} class="size-3.5 text-danger" />
                </Show>
                <button
                  class="flex items-center gap-1"
                  disabled={props.title !== "Dislikes"}
                  title={r.never ? "Never: Studio avoids it entirely" : "Tap to mark Never"}
                  aria-pressed={r.never ? "true" : "false"}
                  onClick={() =>
                    props.onSave({
                      ...props.side,
                      text: text(),
                      refs: refs().map((x) => (x === r ? { ...x, never: !x.never } : x)),
                    })
                  }
                >
                  <span class="text-muted">{KIND[r.kind]}</span>
                  {label(r)}
                </button>
                <button
                  class="-mr-1 grid size-6 place-items-center rounded-full hover:bg-default"
                  aria-label={`Remove ${label(r)}`}
                  onClick={() =>
                    props.onSave({
                      ...props.side,
                      text: text(),
                      refs: refs().filter((x) => x !== r),
                    })
                  }
                >
                  <Icon of={X} class="size-3" />
                </button>
              </span>
            )}
          </For>
          <Menu
            label={`Add to ${props.title}`}
            placement="bottom-start"
            trigger={(p) => (
              <Button {...p} size="sm" variant="ghost">
                <Icon of={Plus} class="size-4" />
                Add
              </Button>
            )}
            items={[
              {
                label: "Model",
                items: (models.data ?? []).map((m) => ({
                  label: modelName(models.data, m.id),
                  onSelect: () => add({ kind: "model", id: m.id }),
                })),
              },
              {
                label: "LoRA",
                items: (loras.data ?? []).map((l) => ({
                  label: l.name,
                  onSelect: () => add({ kind: "lora", id: l.name }),
                })),
              },
              {
                label: "Shape",
                items: SHAPES.map((s) => ({
                  label: s,
                  onSelect: () => add({ kind: "shape", id: s }),
                })),
              },
            ]}
          />
        </div>
      </div>
    </Group>
  );
}

function Learnt(props: {
  title: string;
  traits: TasteTrait[];
  hint?: string;
  samples?: number;
  onAdd: (t: TasteTrait) => void;
}) {
  return (
    <Group
      title={props.title}
      hint={
        props.samples !== undefined ? `${props.hint} From ${props.samples} ratings.` : undefined
      }
    >
      <For each={props.traits} fallback={<p class="py-4 text-sm text-muted">Nothing yet.</p>}>
        {(t) => (
          <Row label={t.name} hint={`${KIND[t.kind]} · ${Math.round(t.score * 100)}%`}>
            <Menu
              label={`${t.name} actions`}
              trigger={(p) => (
                <Button {...p} variant="ghost" label={`More for ${t.name}`}>
                  <Icon of={Ellipsis} />
                </Button>
              )}
              items={[
                {
                  label:
                    props.title === "Leans Away From" ? "Add to Dislikes as Never" : "Add to Likes",
                  onSelect: () => props.onAdd(t),
                },
              ]}
            />
          </Row>
        )}
      </For>
    </Group>
  );
}

/** How often Dream's results with each LoRA are kept. */
function KeepRates() {
  const loras = useLoras();
  return (
    <Group title="Dream Keep Rates" hint="The share of Dream's results you starred, by LoRA.">
      <For each={[...(loras.data ?? [])].sort((a, b) => b.kept - a.kept)}>
        {(l) => (
          <Row label={l.name}>
            <span class="text-sm text-muted tabular-nums">{Math.round(l.kept * 100)}%</span>
          </Row>
        )}
      </For>
    </Group>
  );
}
