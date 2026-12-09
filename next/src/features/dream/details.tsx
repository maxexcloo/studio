import { useNavigate } from "@solidjs/router";
import { Clapperboard, Flag, Maximize2, MessageSquare, RotateCcw } from "lucide";
import { createSignal, For, Show } from "solid-js";
import type { DreamCard } from "studio-web/types";

import { paramsOf, type Media } from "../../api/media";
import { dateTime } from "../../lib/format";
import { useCardNotes } from "../../queries/dream";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Sheet } from "../../ui/sheet";
import { TextArea } from "../../ui/text-field";
import { setHandover } from "../chat/links";
import { animate, recreate } from "../composer/draft";
import { viewerPath } from "../viewer/link";
import { sourceLabel } from "./card";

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
  media?: Media;
  project?: string;
  onReport: () => void;
}) {
  const navigate = useNavigate();
  const notes = useCardNotes();
  const [text, setText] = createSignal(() => props.card.notes ?? "");
  let timer = 0;
  const type = (v: string) => {
    setText(v);
    clearTimeout(timer);
    timer = window.setTimeout(() => notes.mutate({ id: props.card.id, text: v }), 600);
  };
  const go = (path: string) => {
    props.onOpenChange(false);
    navigate(path);
  };
  const inputs = () => props.card.inputs as { model?: string; styles?: string };
  return (
    <Sheet open={props.open} onOpenChange={props.onOpenChange} title="Details" placement="right">
      <section class="space-y-1">
        <h3 class="text-xs text-muted">Why Dream Made This</h3>
        <p class="text-sm">{props.card.reason}</p>
        <dl class="divide-y divide-separator">
          <Row label="Source">{sourceLabel(props.card)}</Row>
          <Row label="Project">{props.project}</Row>
          <Row label="Styles">{inputs().styles}</Row>
          <Row label="Model">{inputs().model}</Row>
          <Row label="Score">{props.card.reviewScore?.toFixed(2)}</Row>
        </dl>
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
              <Row label="Seed">{paramsOf(m()).seed?.toString()}</Row>
              <Row label="Steps">{paramsOf(m()).steps?.toString()}</Row>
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
                    label: "Ask About This",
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
                    label: "Report…",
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
