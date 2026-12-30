import { createSignal, Show } from "solid-js";

import type { TasteRef } from "../../api/types.gen";
import { SuggestionsButton } from "../../app/openers/suggestions-button";
import { hasPlugin, useMe } from "../../queries/account/settings";
import { useLikeRates } from "../../queries/library/library";
import { useSuggestionCounts } from "../../queries/plugins/suggestions";
import { useSaveTaste, useTaste } from "../../queries/plugins/taste";
import { Toolbar } from "../../ui/bars/toolbar";
import { Button } from "../../ui/buttons/button";
import { Segmented } from "../../ui/buttons/segmented";
import { Confirm } from "../../ui/dialogs/confirm";
import { Group } from "../../ui/rows/group";
import { Row } from "../../ui/rows/row";
import { Learnt, Variety } from "./learnt";
import { sameRef } from "./names";
import { Notes } from "./notes";
import { TastePreferences } from "./preferences";
import { useTasteAction } from "./queries";

/** Taste: what you said (what every prompt includes and never uses, your likes, dislikes and notes, and where Studio uses them), then what Studio learnt from what you ask for, make and rate. */
export default function Taste() {
  const taste = useTaste();
  const save = useSaveTaste();
  const action = useTasteAction();
  const me = useMe();
  const rates = useLikeRates(() => hasPlugin(me, "dream"));
  const waiting = useSuggestionCounts();
  const [resetting, setResetting] = createSignal(false);
  const [extent, setExtent] = createSignal<"reset" | "clear">("reset");
  const prefs = () => taste.data!.preferences;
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
      <Show when={waiting().taste}>
        {(n) => <Toolbar noun="Taste" tools={<SuggestionsButton count={n()} />} />}
      </Show>
      <TastePreferences prefs={prefs()} onSave={(patch) => save.mutate(patch)} />
      <Notes notes={taste.data!.notes ?? []} />
      <Learnt
        profile={taste.data!}
        rates={rates.isSuccess ? rates.data : undefined}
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
      <Show when={rates.isSuccess && rates.data}>{(r) => <Variety alike={r().alike} />}</Show>
      <Group title="Danger Zone">
        <Row label="Reset Taste" hint="Forgets what Studio learnt, or everything here.">
          <Button
            size="sm"
            variant="secondary"
            aria-label="Reset Taste"
            onClick={() => {
              setExtent("reset");
              setResetting(true);
            }}
          >
            Reset
          </Button>
        </Row>
      </Group>
      <Confirm
        open={resetting()}
        onOpenChange={setResetting}
        title="Reset Taste"
        action="Reset"
        danger
        onConfirm={() => action.mutate(extent())}
      >
        <div class="space-y-3">
          <Segmented
            label="Reset"
            value={extent()}
            onChange={setExtent}
            options={[
              { value: "reset", label: "What Studio Learnt" },
              { value: "clear", label: "Everything" },
            ]}
          />
          <p>
            {extent() === "clear"
              ? "Clears Always, Never, your likes, dislikes, notes and everything learnt. Your ratings stay."
              : "Studio forgets what it learnt and starts fresh from your next ratings, results and requests."}
          </p>
        </div>
      </Confirm>
    </Show>
  );
}
