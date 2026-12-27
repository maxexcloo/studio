import { ArrowUpRight, Flag } from "lucide";
import { createSignal, onCleanup, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { DreamCard, DreamProject, StoreMedia } from "../../api/types.gen";
import { follow } from "../../lib/link";
import { useCardNotes } from "../../queries/dream";
import { useModelName } from "../../queries/models";
import { hasPlugin, useMe } from "../../queries/settings";
import { DetailSection as Section } from "../../ui/detail-section";
import { Icon } from "../../ui/icon";
import { LongText } from "../../ui/long-text";
import { Menu, type MenuItem, MoreButton } from "../../ui/menu";
import { DetailLink, Facts, Row } from "../../ui/row";
import { Sheet } from "../../ui/sheet";
import { TextArea } from "../../ui/text-field";
import { Details as ItemDetails } from "../viewer/details";
import { useOpenViewer } from "../viewer/link";
import { modelOf, sourceLabel } from "./card";
import { useCardAsks } from "./menus";
import { REASONS, type Reason } from "./verdict";

/** A result's details, as the viewer gives them; a link in them leaves the sheet for its page. */
const Shown = (props: { media: StoreMedia; onLeave: () => void }) => (
  <div onClick={(e) => (e.target as Element).closest("a") && props.onLeave()}>
    <ItemDetails item={props.media} />
  </div>
);

/** Review's Details: the shown result's, with Open and Report under its ⋯. */
export function ReviewDetails(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  media?: StoreMedia;
  onReport: () => void;
}) {
  const openViewer = useOpenViewer();
  const leaving = (run: () => void) => () => {
    props.onOpenChange(false);
    run();
  };
  return (
    <Sheet
      open={props.open && !!props.media}
      onOpenChange={props.onOpenChange}
      title="Details"
      placement="right"
      reopens
      actions={
        <Menu
          label="More"
          trigger={(p) => <MoreButton {...p} size="sm" />}
          items={[
            {
              label: "Open",
              icon: <Icon of={ArrowUpRight} />,
              onSelect: leaving(() => openViewer(props.media!)),
            },
            {
              label: "Report…",
              icon: <Icon of={Flag} />,
              divider: true,
              onSelect: leaving(props.onReport),
            },
          ]}
        />
      }
    >
      <Show when={props.media}>
        {(m) => <Shown media={m()} onLeave={() => props.onOpenChange(false)} />}
      </Show>
    </Sheet>
  );
}

/** Why Dream made this card and its notes (Dream reads them), then the shown result's details as the viewer shows them. */
export function Details(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  card: DreamCard;
  media?: StoreMedia;
  project?: DreamProject;
  onReport: () => void;
}) {
  const openViewer = useOpenViewer();
  const modelName = useModelName();
  const me = useMe();
  const notes = useCardNotes();
  const asks = useCardAsks();
  const [text, setText] = createSignal(() => props.card.notes ?? "");
  let timer = 0;
  onCleanup(() => clearTimeout(timer));
  const type = (v: string) => {
    setText(v);
    const cardId = props.card.id;
    clearTimeout(timer);
    timer = window.setTimeout(() => notes.mutate({ id: cardId, text: v }), 600);
  };
  const inputs = () => props.card.inputs as { likes?: string[]; styles?: string } | null;
  /** A page the card came from, which the sheet closes for. */
  const link = (href: string, label: string) => (
    <DetailLink href={href} onClick={() => props.onOpenChange(false)}>
      {label}
    </DetailLink>
  );
  const taste = () => ["explore", "taste"].includes(props.card.source) && hasPlugin(me, "taste");
  const review = () => {
    const c = props.card.choices?.find((x) => x.mediaId === props.media?.id);
    return c?.aiScore === undefined
      ? undefined
      : [`${c.aiScore}/10`, c.aiNote].filter(Boolean).join(" · ");
  };
  /** What the card was drawn from: only remasters and extensions start from a video. */
  const source = (id: number) => ({
    id,
    kind: ["remaster", "extend"].includes(props.card.source) ? "video" : "image",
  });
  /** Closes the sheet for an item's viewer over Dream. */
  const go = (to: Pick<StoreMedia, "id" | "kind">) => {
    props.onOpenChange(false);
    openViewer(to);
  };
  const cardActions = (m: StoreMedia): MenuItem[] => [
    { label: "Open", icon: <Icon of={ArrowUpRight} />, onSelect: () => go(m) },
    ...asks(props.card, m).map((a, i) => ({
      label: a.label,
      icon: <Icon of={a.icon} />,
      divider: i === 0 || !!a.divider,
      onSelect: () => {
        props.onOpenChange(false);
        a.run();
      },
    })),
    {
      label: "Report…",
      icon: <Icon of={Flag} />,
      divider: true,
      onSelect: () => {
        props.onOpenChange(false);
        props.onReport();
      },
    },
  ];
  return (
    <Sheet
      open={props.open}
      onOpenChange={props.onOpenChange}
      title="Details"
      placement="right"
      reopens
      actions={
        <Show when={props.media}>
          {(m) => (
            <Menu
              label="More"
              trigger={(p) => <MoreButton {...p} size="sm" />}
              items={() => cardActions(m())}
            />
          )}
        </Show>
      }
    >
      <div class="space-y-3">
        <Section title="Why Dream Made This">
          <p class="mb-1 text-sm wrap-break-word">{props.card.reason}</p>
          <div>
            <Facts
              rows={[
                // A card made from one item links to it below instead.
                ["Drawn From", !props.card.sourceId && inputs()?.likes?.join(" · ")],
                ["Failed", props.card.error && "Couldn't make every result."],
                // A result names its model under Generation below.
                ["Model", !props.media && modelOf(props.card, modelName)],
                [
                  "Set Aside",
                  props.card.status === "decided" && props.card.passReason
                    ? REASONS[props.card.passReason as Reason]
                    : undefined,
                ],
                [
                  "Project",
                  props.project &&
                    link(
                      `/dream-settings/projects?project=${props.project.id}`,
                      props.project.name,
                    ),
                ],
                [
                  "Source",
                  <>
                    {sourceLabel(props.card)}
                    <Show when={taste()}> · {link("/dream-settings/taste", "Open Taste")}</Show>
                  </>,
                ],
                ["Styles", inputs()?.styles],
              ]}
            />
            <Show when={review()}>
              {(note) => (
                <Row dense wrap label="Dream's Review">
                  {note()}
                </Row>
              )}
            </Show>
          </div>
          <Show when={props.card.sourceId}>
            {(id) => (
              <a
                href={openViewer.href(source(id()))}
                onClick={(e) => follow(e, () => go(source(id())))}
                draggable="false"
                class="mt-2 flex w-fit items-center gap-2 rounded-md text-sm pointer-coarse:min-h-11 text-muted hover:text-foreground focus-visible:status-focused"
              >
                <img src={thumbUrl({ id: id() })} alt="" class="size-12 rounded-sm object-cover" />
                Drawn From
              </a>
            )}
          </Show>
        </Section>
        <Section title="Card Notes">
          <TextArea
            hideLabel
            label="Card Notes"
            value={text()}
            onChange={type}
            placeholder="Tell Dream what to change next time"
          />
        </Section>
        <Show
          when={props.media}
          fallback={
            <Show when={props.card.prompt}>
              {(prompt) => (
                <Section title="Prompt" copy={{ text: prompt(), label: "Copy Prompt" }}>
                  <LongText of={props.card.id} class="select-text">
                    {prompt()}
                  </LongText>
                </Section>
              )}
            </Show>
          }
        >
          {(m) => <Shown media={m()} onLeave={() => props.onOpenChange(false)} />}
        </Show>
      </div>
    </Sheet>
  );
}
