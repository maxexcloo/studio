import { useNavigate } from "@solidjs/router";
import {
  CircleHelp,
  Clapperboard,
  Flag,
  Layers,
  Maximize2,
  MessageSquare,
  RotateCcw,
  Sparkles,
  Wand,
} from "lucide";
import { createSignal, For, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { DreamCard, DreamProject, StoreMedia } from "../../api/types.gen";
import { dateTime } from "../../lib/format";
import { useCardNotes, useMoreLikeThis, useVariations } from "../../queries/dream";
import { useModels } from "../../queries/models";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { DialogFooter } from "../../ui/modal";
import { Sheet } from "../../ui/sheet";
import { TextArea } from "../../ui/text-field";
import { setHandover } from "../chat/links";
import { animate, recreate } from "../composer/draft";
import { viewerPath } from "../viewer/link";
import { openAsk } from "./ask";
import { aiScore, modelOf, sourceLabel } from "./card";

const Row = (props: { label: string; children: string | undefined }) => (
  <Show when={props.children}>
    <div class="flex gap-4 py-1.5 text-sm">
      <dt class="w-24 shrink-0 text-muted">{props.label}</dt>
      <dd class="min-w-0 flex-1">{props.children}</dd>
    </div>
  </Show>
);

/** Why Dream made this card, its notes (Dream reads them) and the shown take's details. */
export function Details(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  card: DreamCard;
  media?: StoreMedia;
  project?: DreamProject;
  onReport: () => void;
}) {
  const navigate = useNavigate();
  const models = useModels();
  const notes = useCardNotes();
  const more = useMoreLikeThis();
  const variations = useVariations();
  const [text, setText] = createSignal(() => props.card.notes ?? "");
  let timer = 0;
  const type = (v: string) => {
    setText(v);
    clearTimeout(timer);
    timer = window.setTimeout(() => notes.mutate({ id: props.card.id, text: v }), 600);
  };
  const styles = () => {
    const inputs = props.card.inputs;
    return inputs && typeof inputs === "object" && !Array.isArray(inputs)
      ? (inputs.styles as string | undefined)
      : undefined;
  };
  const review = () => {
    const c = props.card.choices?.find((x) => x.mediaId === props.media?.id);
    return c?.aiScore === undefined
      ? undefined
      : [`${c.aiScore}/10`, c.aiNote].filter(Boolean).join(" · ");
  };
  const go = (path: string) => {
    props.onOpenChange(false);
    navigate(path);
  };
  return (
    <Sheet
      open={props.open}
      onOpenChange={props.onOpenChange}
      title="Details"
      placement="right"
      footer={
        <DialogFooter>
          <Button onClick={() => props.onOpenChange(false)}>Done</Button>
        </DialogFooter>
      }
    >
      <section class="space-y-1">
        <h3 class="text-xs text-muted">Why Dream Made This</h3>
        <p class="text-sm">{props.card.reason}</p>
        <dl class="divide-y divide-separator">
          <Row label="Source">{sourceLabel(props.card)}</Row>
          <Row label="Project">{props.project?.name}</Row>
          <Row label="Person">{props.project?.person}</Row>
          <Row label="Styles">{styles()}</Row>
          <Row label="Model">{modelOf(props.card, models.data)}</Row>
          <Row label="Score">{aiScore(props.card)}</Row>
          <Row label="Dream's Review">{review()}</Row>
          <Row label="Failed">{props.card.error}</Row>
        </dl>
        <Show when={props.card.sourceId}>
          {(id) => (
            <button
              type="button"
              class="mt-2 flex items-center gap-2 rounded-md text-sm text-muted hover:text-foreground focus-visible:status-focused"
              onClick={() => go(viewerPath({ id: id(), kind: props.card.kind }))}
            >
              <img src={thumbUrl({ id: id() })} alt="" class="size-12 rounded-sm object-cover" />
              Drawn From
            </button>
          )}
        </Show>
      </section>
      <section class="mt-4 space-y-2">
        <h3 class="text-xs text-muted">Card Notes</h3>
        <TextArea
          label="Card Notes"
          value={text()}
          onChange={type}
          placeholder="Tell Dream what to change next time"
          class="text-base md:text-sm"
        />
      </section>
      <Show when={props.media}>
        {(m) => (
          <section class="mt-4 space-y-1">
            <h3 class="text-xs text-muted">{m().title}</h3>
            <dl class="divide-y divide-separator">
              <Row label="Size">{`${m().width} × ${m().height}`}</Row>
              <Row label="Seed">{m().settings.seed?.toString()}</Row>
              <Row label="Steps">{m().settings.steps?.toString()}</Row>
              <Row label="Made">{dateTime(m().createdAt)}</Row>
            </dl>
            <div class="flex flex-wrap gap-2 pt-3">
              <For
                each={[
                  { label: "Open", icon: Maximize2, run: () => go(viewerPath(m())) },
                  {
                    label: "Recreate",
                    icon: RotateCcw,
                    run: () => {
                      recreate(m());
                      go("/create");
                    },
                  },
                  ...(m().kind === "image"
                    ? [
                        {
                          label: "Animate",
                          icon: Clapperboard,
                          run: () => {
                            animate(m());
                            go("/create");
                          },
                        },
                      ]
                    : []),
                  {
                    label: "Chat About This",
                    icon: MessageSquare,
                    run: () => {
                      setHandover({
                        text: "Why did Dream make this, and what would make it better?",
                        images: [m().id],
                      });
                      go("/chat");
                    },
                  },
                  {
                    label: "Why This Card?",
                    icon: CircleHelp,
                    run: () => {
                      props.onOpenChange(false);
                      openAsk(props.card, "Why This Card?");
                    },
                  },
                  {
                    label: "What Would Make It Better?",
                    icon: Wand,
                    run: () => {
                      props.onOpenChange(false);
                      openAsk(props.card, "What Would Make It Better?");
                    },
                  },
                  {
                    label: "More Like This",
                    icon: Sparkles,
                    run: () => more.mutate({ card: props.card, mediaId: m().id }),
                  },
                  ...(m().kind === "image"
                    ? [
                        {
                          label: "4 Variations",
                          icon: Layers,
                          run: () => variations.mutate({ card: props.card, mediaId: m().id }),
                        },
                      ]
                    : []),
                  {
                    label: "Report",
                    icon: Flag,
                    run: () => {
                      props.onOpenChange(false);
                      props.onReport();
                    },
                  },
                ]}
              >
                {(a) => (
                  <Button variant="secondary" size="sm" onClick={a.run}>
                    <Icon of={a.icon} />
                    {a.label}
                  </Button>
                )}
              </For>
            </div>
          </section>
        )}
      </Show>
    </Sheet>
  );
}
