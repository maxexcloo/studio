import { ArrowUpRight, Flag, Pencil } from "lucide";
import { For, Show } from "solid-js";

import { thumbUrl } from "../../../api/media";
import type { DreamCard, DreamProject, StoreCharacter, StoreMedia } from "../../../api/types.gen";
import { openCharacter } from "../../../app/openers/characters";
import { useOpenViewer } from "../../../app/viewer/viewer-link";
import { follow } from "../../../lib/history/link";
import { hasPlugin, useMe } from "../../../queries/account/settings";
import { useLoraTitles } from "../../../queries/library/library";
import { useModelName } from "../../../queries/models/models";
import { Sheet } from "../../../ui/layers/sheet";
import { Icon } from "../../../ui/marks/icon";
import { Menu, type MenuItem, MoreButton } from "../../../ui/menus/menu";
import { DetailSection as Section } from "../../../ui/rows/detail-section";
import { DetailLink, Facts, Row } from "../../../ui/rows/row";
import { LongText } from "../../../ui/text/long-text";
import { Shown } from "../../viewer/details/review-details";
import { mediaOf } from "../queries/deck";
import { useCardAsks } from "./asks";
import { hasSides, idsOf, modelOf, sideDetail, sideLabels, sourceLabel } from "./card";

/** Why Dream made this card, then the shown result's details as the viewer shows them. */
export function Details(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  card: DreamCard;
  media?: StoreMedia;
  project?: DreamProject;
  onReport: () => void;
  /** A character card's person was saved from the wizard. */
  onSaved: (card: DreamCard, character: StoreCharacter) => void;
}) {
  const openViewer = useOpenViewer();
  const modelName = useModelName();
  const loraTitle = useLoraTitles();
  /** Each result of a card told apart by labels, with what else it was made with. */
  const sides = () => {
    if (!hasSides(props.card)) return [];
    const labels = sideLabels(props.card, modelName, loraTitle);
    return mediaOf(props.card).map((m, i) => ({
      id: m.id,
      label: labels[i]!,
      detail: sideDetail(props.card, m, labels[i]!, modelName, loraTitle),
    }));
  };
  const me = useMe();
  const asks = useCardAsks();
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
  /** Closes the sheet for an item's viewer over Dream, paging through those it is `among`. */
  const go = (to: Pick<StoreMedia, "id" | "kind">, among?: number[]) => {
    props.onOpenChange(false);
    openViewer(to, among);
  };
  /** Opens the wizard on a character card's person; saving them there keeps the card. */
  const editFirst = (character: StoreCharacter) => {
    // The deck may deal another card before they are saved.
    const { card, onSaved } = props;
    props.onOpenChange(false);
    openCharacter({ character, card: card.id, onSaved: (saved) => onSaved(card, saved) });
  };
  const cardActions = (m: StoreMedia): MenuItem[] => [
    props.card.character
      ? {
          label: "Edit First…",
          icon: <Icon of={Pencil} />,
          onSelect: () => editFirst(props.card.character!),
        }
      : {
          label: "Open",
          icon: <Icon of={ArrowUpRight} />,
          onSelect: () => go(m, idsOf(props.card)),
        },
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
        <Show when={props.card.character ? mediaOf(props.card)[0] : props.media}>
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
        <Show when={sides().length}>
          <Section title="What Differs">
            <ul class="space-y-2 text-sm">
              <For each={sides()} keyed={(side) => side.id}>
                {(side) => (
                  <li aria-current={side().id === props.media?.id ? "true" : undefined}>
                    <p class="wrap-break-word">
                      {side().label}
                      <Show when={side().id === props.media?.id}>
                        <span class="text-muted"> · Showing</span>
                      </Show>
                    </p>
                    <p class="text-xs wrap-break-word text-muted">{side().detail}</p>
                  </li>
                )}
              </For>
            </ul>
          </Section>
        </Show>
        <Show
          when={props.media}
          fallback={
            <Show when={props.card.prompt}>
              {(prompt) => (
                <Section
                  title={props.card.character ? "Appearance" : "Prompt"}
                  copy={{
                    text: prompt(),
                    label: props.card.character ? "Copy Appearance" : "Copy Prompt",
                  }}
                >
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
