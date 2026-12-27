import { useNavigate } from "@solidjs/router";
import { UserRoundPlus } from "lucide";
import { createSignal, Show } from "solid-js";

import type { TasteRef } from "../../api/types.gen";
import { count } from "../../lib/format";
import { useLikeRates } from "../../queries/dream";
import { hasPlugin, useMe } from "../../queries/settings";
import { useSaveTaste, useTaste, useTasteAction } from "../../queries/taste";
import { Button } from "../../ui/button";
import { Confirm } from "../../ui/confirm";
import { EntryList } from "../../ui/entry-list";
import { Group } from "../../ui/group";
import { Icon } from "../../ui/icon";
import { Row } from "../../ui/row";
import { toast } from "../../ui/toast";
import { openCharacter } from "../characters/open";
import { Asks } from "./asks";
import { DreamRates, Learnt, Variety } from "./learnt";
import { sameRef } from "./names";
import { Notes } from "./notes";
import { TastePreferences } from "./preferences";

/** Taste: what every prompt includes and never uses, what you like and dislike in your words, where Studio uses it, and what it learnt from what you ask for, make and rate. */
export default function Taste() {
  const taste = useTaste();
  const navigate = useNavigate();
  const save = useSaveTaste();
  const action = useTasteAction();
  const me = useMe();
  const rates = useLikeRates(() => hasPlugin(me, "dream"));
  const [confirm, setConfirm] = createSignal<"reset" | "clear">();
  const prefs = () => taste.data!.preferences;
  const asks = (kind: string) => (taste.data!.asks ?? []).filter((a) => a.kind === kind);
  // Such as "12 Ratings & 40 Creations".
  const learntFrom = () => {
    const { samples, creations } = taste.data!.learnt;
    return [samples && count(samples, "Rating"), creations && count(creations, "Creation")]
      .filter(Boolean)
      .join(" & ");
  };
  const addRef = (side: "likes" | "dislikes", ref: TasteRef) => {
    const s = prefs()[side];
    save.mutate({
      [side]: {
        ...s,
        refs: [...(s.refs ?? []).filter((r) => !sameRef(r, ref)), ref],
      },
    });
  };
  return (
    <Show when={taste.data}>
      <div class="space-y-6 pb-8">
        <Show when={taste.data!.suggestions?.length}>
          {(n) => (
            <Group>
              <Row label="Suggestions" hint={`${count(n(), "change")} to your lists to review.`}>
                <Button
                  size="sm"
                  variant="secondary"
                  aria-label="Review Suggestions"
                  onClick={() => navigate("/dream-settings/suggestions")}
                >
                  Review
                </Button>
              </Row>
            </Group>
          )}
        </Show>
        <TastePreferences prefs={prefs()} onSave={(patch) => save.mutate(patch)} />
        <Show when={hasPlugin(me, "dream")}>
          <EntryList
            title="Cast"
            noun="Person"
            empty="No People"
            entries={prefs().cast ?? []}
            onSave={(cast) => save.mutate({ cast })}
            menu={(sketch) => [
              {
                label: "Build Character",
                description: "Writes and pictures them.",
                icon: <Icon of={UserRoundPlus} />,
                onSelect: () =>
                  openCharacter({
                    build: sketch,
                    onSaved: (c) =>
                      void toast.success(`Created ${c.name}`, {
                        action: {
                          label: "Open",
                          onClick: () =>
                            navigate(`/settings/characters?q=${encodeURIComponent(c.name)}`),
                        },
                      }),
                  }),
              },
            ]}
          />
        </Show>
        <Show when={rates.isSuccess && rates.data}>{(r) => <DreamRates rates={r()} />}</Show>
        <Learnt traits={taste.data!.learnt.disliked ?? []} title="Leans Away From" onAdd={addRef} />
        <Asks title="Learnt Avoidances" asks={asks("avoid").filter((a) => !a.suggested)} />
        <Learnt
          traits={taste.data!.learnt.liked ?? []}
          title={`Learnt From ${learntFrom() || "Your Ratings & Creations"}`}
          action={
            <Button
              size="sm"
              variant="secondary"
              aria-label="Refresh Learnt Taste"
              title="Learns again from everything you've made and rated."
              disabled={action.isPending}
              onClick={() => action.mutate("refresh")}
            >
              Refresh
            </Button>
          }
          onAdd={addRef}
        />
        <Notes notes={taste.data!.notes ?? []} />
        <Asks title="Often Asked For" asks={asks("want")} />
        <Show when={rates.isSuccess && rates.data}>{(r) => <Variety alike={r().alike} />}</Show>
        <Group title="Danger Zone">
          <Row
            label="Clear Taste Profile"
            hint="Clears your rules, likes, dislikes, notes and all learnt."
          >
            <Button
              size="sm"
              variant="secondary"
              aria-label="Clear Taste Profile"
              onClick={() => setConfirm("clear")}
            >
              Clear
            </Button>
          </Row>
          <Row label="Reset Learnt Taste" hint="Forgets what Studio learnt and starts fresh.">
            <Button
              size="sm"
              variant="secondary"
              aria-label="Reset Learnt Taste"
              onClick={() => setConfirm("reset")}
            >
              Reset
            </Button>
          </Row>
        </Group>
        <Confirm
          open={!!confirm()}
          onOpenChange={(open) => !open && setConfirm(undefined)}
          title={confirm() === "clear" ? "Clear Taste Profile" : "Reset Learnt Taste"}
          action={confirm() === "clear" ? "Clear" : "Reset"}
          danger
          onConfirm={() => action.mutate(confirm()!)}
        >
          <p>
            {confirm() === "clear"
              ? "Clears Always, Never, your likes, dislikes, notes and everything learnt. Your ratings stay."
              : "Studio forgets what it learnt and starts fresh from your next ratings, results and requests."}
          </p>
        </Confirm>
      </div>
    </Show>
  );
}
