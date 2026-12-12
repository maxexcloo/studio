import { createSignal, Show } from "solid-js";

import type { TasteRef } from "../../api/types.gen";
import { count } from "../../lib/format";
import { useSaveTaste, useTaste, useTasteAction } from "../../queries/taste";
import { Button } from "../../ui/button";
import { Chips } from "../../ui/chips";
import { Confirm } from "../../ui/confirm";
import { Group } from "../settings/form";
import { KeepRates, Learnt } from "./learnt";
import { sameRef } from "./names";
import { Side } from "./side";

const AREAS: [string, string][] = [
  ["chat", "Chats"],
  ["dream", "Dream"],
  ["prompts", "Prompt Writing"],
  ["suggestions", "Suggestions"],
];

/** Taste: what you like and dislike in your words, where Studio uses it, and what it learnt from your ratings. */
export default function Taste() {
  const taste = useTaste();
  const save = useSaveTaste();
  const action = useTasteAction();
  const [confirm, setConfirm] = createSignal<"reset" | "clear">();
  const prefs = () => taste.data!.preferences;
  const addRef = (side: "likes" | "dislikes", ref: TasteRef) => {
    const s = prefs()[side];
    if (!s.refs?.some((r) => sameRef(r, ref)))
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
            label="Use My Taste In"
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
        hint={`${taste.data!.learnt.summary || "Like and dislike a few results, then Refresh."} ${taste.data!.learnt.samples ? ` From ${count(taste.data!.learnt.samples, "rating")}.` : ""}`}
        action="Add to Likes"
        onAdd={(ref) => addRef("likes", ref)}
      />
      <Learnt
        traits={taste.data!.learnt.disliked ?? []}
        title="Leans Away From"
        action="Add to Dislikes as Never"
        onAdd={(ref) => addRef("dislikes", ref)}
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
