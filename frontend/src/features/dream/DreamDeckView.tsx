import { Button, Stack, Text } from "@mantine/core";
import { useMutation, useQueries, useQuery } from "@tanstack/react-query";
import { type SetStateAction, useMemo, useState } from "react";
import { Link, useLocation } from "react-router";
import { type DreamState, api, dreamQueries, queries } from "studio-web";
import type { StoreMedia } from "studio-web/types";

import { EmptyState } from "../../ui/EmptyState";
import { icons } from "../../ui/icons";
import { LoadFailed } from "../../ui/LoadFailed";
import { LoadingState } from "../../ui/LoadingState";
import { plural } from "../../ui/plural";
import { useUpscaleShown } from "../gallery/upscale";
import { useAccess } from "../generation/composer/access";
import { type DreamKind, mediaOf } from "./cards";
import { type DeckCard, dreamDeckCard } from "./deck";
import { dreamQuota } from "./DreamAllocation";
import { DreamDeck } from "./DreamDeck";
import type { Judgement } from "./verdicts";

/** How many ready cards load their media ahead. */
const depth = 6;

const reasons: Record<string, string> = {
  exploring: "Dream is exploring something new.",
  learning: "Dream is making something.",
  offline: "Dream waits for its models to return.",
  quota_reached: "Today's limit is reached.",
  waiting: "Dream works when the queue is free.",
};

/** The deck once every card is judged, or while Dream is off or paused. */
function Empty({ state, kind }: { state: DreamState; kind: DreamKind }) {
  const { admin } = useAccess();
  const location = useLocation();
  const turnOn = useMutation({
    mutationFn: () =>
      api.request("PUT /api/plugins/dream/settings", {
        body: { ...state.settings, enabled: true },
      }),
  });
  const retry = useMutation({ mutationFn: () => api.request("POST /api/plugins/dream/retry") });
  const resume = useMutation({ mutationFn: () => api.request("POST /api/plugins/dream/resume") });
  if (!state.effective.enabled)
    return (
      <EmptyState
        fill
        action={
          !state.locked?.includes("enabled") ? (
            <Button
              leftSection={<icons.resume size={16} />}
              disabled={turnOn.isPending}
              onClick={() => turnOn.mutate()}
            >
              Turn On
            </Button>
          ) : admin ? (
            <Button
              component={Link}
              to="/settings#dream-policy"
              state={{ backgroundLocation: location }}
            >
              Open Dream Policy
            </Button>
          ) : (
            <Text size="xs">Set by an administrator.</Text>
          )
        }
      >
        Dream is off.
      </EmptyState>
    );
  if (state.paused)
    return (
      <EmptyState
        fill
        action={
          <Button
            leftSection={<icons.resume size={16} />}
            disabled={resume.isPending}
            onClick={() => resume.mutate()}
          >
            Resume
          </Button>
        }
      >
        Dream is paused.
      </EmptyState>
    );
  const { failed, pending } = state.counts[kind];
  const quota = dreamQuota(state);
  return (
    <EmptyState
      fill
      action={
        <Stack gap={4} fz="xs" align="center">
          <span>
            {pending
              ? `${plural(pending, kind === "image" ? "image" : "video")} on the way.`
              : state.error || reasons[state.status] || reasons.waiting}
          </span>
          {quota && <span>{quota}</span>}
          {failed > 0 && (
            <Button
              size="compact-sm"
              variant="default"
              disabled={retry.isPending}
              onClick={() => retry.mutate()}
            >
              Retry {plural(failed, "Failed Card")}
            </Button>
          )}
        </Stack>
      }
    >
      Nothing new yet.
    </EmptyState>
  );
}

/**
 * Dream's deck of one kind: its ready cards, each once its results have loaded, newest first. Each
 * kind keeps its own Undo history while the other shows.
 */
export function DreamDeckView({ kind, state }: { kind: DreamKind; state: DreamState }) {
  const cards = useQuery({ ...dreamQueries.cards(kind), enabled: state.effective.enabled });
  const [decided, setDecided] = useState<Set<string>>(() => new Set());
  const [histories, setHistories] = useState<Record<DreamKind, Judgement[]>>({
    image: [],
    video: [],
  });
  const setHistory = (update: SetStateAction<Judgement[]>) =>
    setHistories((previous) => ({
      ...previous,
      [kind]: typeof update === "function" ? update(previous[kind]) : update,
    }));
  const [upscaleShown] = useUpscaleShown();
  const ready = useMemo(
    () => (cards.data?.cards ?? []).filter((card) => card.status === "ready"),
    [cards.data],
  );
  const waiting = ready.filter((card) => !decided.has(`card:${card.id}`)).slice(0, depth);
  const items = useQueries({
    queries: waiting.flatMap(mediaOf).map((id) => queries.item(id)),
    combine: (results) =>
      new Map(
        results.flatMap(({ data }) => (data ? [[data.id, data] as [number, StoreMedia]] : [])),
      ),
  });
  // Cards keep their order: one still loading holds back the ones after it.
  const deck: DeckCard[] = [];
  for (const card of waiting) {
    const shown = dreamDeckCard(card, items, upscaleShown);
    if (!shown) break;
    deck.push(shown);
  }
  if (state.effective.enabled && cards.isPending)
    return <LoadingState fill label="Loading Dream" />;
  if (cards.isError) return <LoadFailed error={cards.error}>Couldn't load Dream.</LoadFailed>;
  return (
    <DreamDeck
      key={kind}
      cards={state.effective.enabled ? deck : []}
      waiting={deck.length === 0 && waiting.length > 0}
      empty={<Empty state={state} kind={kind} />}
      history={histories[kind]}
      setHistory={setHistory}
      setDecided={setDecided}
    />
  );
}
