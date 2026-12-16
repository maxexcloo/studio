import { useNavigate } from "@solidjs/router";
import { Clapperboard, Flag, Maximize2, RotateCcw } from "lucide";
import { createSignal, For, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { DreamCard, DreamProject, StoreMedia } from "../../api/types.gen";
import { dateTime } from "../../lib/format";
import { useCardNotes } from "../../queries/dream";
import { useModels } from "../../queries/models";
import { Button } from "../../ui/button";
import { DetailSection as Section } from "../../ui/detail-section";
import { Icon } from "../../ui/icon";
import { Row } from "../../ui/row";
import { Sheet } from "../../ui/sheet";
import { TextArea } from "../../ui/text-field";
import { animate, recreate } from "../composer/draft";
import { useOpenViewer } from "../viewer/link";
import { aiScore, modelOf, sourceLabel } from "./card";
import { useCardAsks } from "./menus";

/** A detail's row, shown only with a value. */
const Detail = (props: { label: string; children: string | undefined }) => (
  <Show when={props.children}>
    <Row dense label={props.label}>
      {props.children}
    </Row>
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
  const navigate = useNavigate(),
    openViewer = useOpenViewer();
  const models = useModels();
  const notes = useCardNotes();
  const asks = useCardAsks();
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
  /** Closes the sheet for a page, or for an item's viewer over Dream. */
  const go = (to: string | Pick<StoreMedia, "id" | "kind">) => {
    props.onOpenChange(false);
    if (typeof to === "string") navigate(to);
    else openViewer(to);
  };
  return (
    <Sheet open={props.open} onOpenChange={props.onOpenChange} title="Details" placement="right">
      <Section title="Why Dream Made This">
        <p class="text-sm">{props.card.reason}</p>
      </Section>
      <Show when={props.card.prompt}>
        {(prompt) => (
          <Section title="Prompt" copy={{ text: prompt(), label: "Copy Prompt" }}>
            <p class="text-sm leading-relaxed select-text">{prompt()}</p>
          </Section>
        )}
      </Show>
      <Section>
        <div class="divide-y divide-separator">
          <Detail label="Source">{sourceLabel(props.card)}</Detail>
          <Detail label="Project">{props.project?.name}</Detail>
          <Detail label="Person">{props.project?.person}</Detail>
          <Detail label="Styles">{styles()}</Detail>
          <Detail label="Model">{modelOf(props.card, models.data, props.media?.id)}</Detail>
          <Detail label="Score">{aiScore(props.card)}</Detail>
          <Detail label="Dream's Review">{review()}</Detail>
          <Detail label="Failed">{props.card.error}</Detail>
        </div>
        <Show when={props.card.sourceId}>
          {(id) => (
            <button
              type="button"
              class="mt-2 flex items-center gap-2 rounded-md text-sm text-muted hover:text-foreground focus-visible:status-focused"
              onClick={() =>
                go({
                  id: id(),
                  // Only remasters and extensions start from a video.
                  kind: ["remaster", "extend"].includes(props.card.source) ? "video" : "image",
                })
              }
            >
              <img src={thumbUrl({ id: id() })} alt="" class="size-12 rounded-sm object-cover" />
              Drawn From
            </button>
          )}
        </Show>
      </Section>
      <Section title="Card Notes">
        <TextArea
          label="Card Notes"
          value={text()}
          onChange={type}
          placeholder="Tell Dream what to change next time"
          class="text-sm pointer-coarse:text-base"
        />
      </Section>
      <Show when={props.media}>
        {(m) => (
          <Section title={m().title}>
            <div class="divide-y divide-separator">
              <Detail label="Size">{`${m().width} × ${m().height}`}</Detail>
              <Detail label="Seed">{m().settings.seed?.toString()}</Detail>
              <Detail label="Steps">{m().settings.steps?.toString()}</Detail>
              <Detail label="Made">{dateTime(m().createdAt)}</Detail>
            </div>
            <div class="flex flex-wrap gap-2 pt-3">
              <For
                each={[
                  { label: "Open", icon: Maximize2, run: () => go(m()) },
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
                  ...asks(props.card, m()).map((a) => ({
                    ...a,
                    run: () => {
                      props.onOpenChange(false);
                      a.run();
                    },
                  })),
                  {
                    label: "Report…",
                    icon: Flag,
                    run: () => {
                      props.onOpenChange(false);
                      props.onReport();
                    },
                  },
                ]}
                keyed={(a) => a.label}
              >
                {(a) => (
                  <Button variant="secondary" size="sm" onClick={a().run}>
                    <Icon of={a().icon} />
                    {a().label}
                  </Button>
                )}
              </For>
            </div>
          </Section>
        )}
      </Show>
    </Sheet>
  );
}
