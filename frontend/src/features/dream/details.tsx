import { Ellipsis, ExternalLink, Flag } from "lucide";
import { createSignal, onCleanup, Show } from "solid-js";

import { thumbUrl } from "../../api/media";
import type { DreamCard, DreamProject, StoreMedia } from "../../api/types.gen";
import { dateTime } from "../../lib/format";
import { follow } from "../../lib/link";
import { useCardNotes } from "../../queries/dream";
import { useModels } from "../../queries/models";
import { hasPlugin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { DetailSection as Section } from "../../ui/detail-section";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { Facts } from "../../ui/row";
import { Sheet } from "../../ui/sheet";
import { TextArea } from "../../ui/text-field";
import { useOpenViewer } from "../viewer/link";
import { modelOf, sourceLabel } from "./card";
import { useCardAsks } from "./menus";

/** Why Dream made this card, its notes (Dream reads them) and the shown take's details. */
export function Details(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  card: DreamCard;
  media?: StoreMedia;
  project?: DreamProject;
  onReport: () => void;
}) {
  const openViewer = useOpenViewer();
  const models = useModels();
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
    <a
      href={href}
      onClick={() => props.onOpenChange(false)}
      class="rounded-sm underline outline-none focus-visible:status-focused"
    >
      {label}
    </a>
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
    { label: "Open", icon: <Icon of={ExternalLink} />, onSelect: () => go(m) },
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
      actions={
        <Show when={props.media}>
          {(m) => (
            <Menu
              label="Card Actions"
              trigger={(p) => (
                <Button {...p} variant="ghost" size="sm" label="Card Actions">
                  <Icon of={Ellipsis} />
                </Button>
              )}
              items={() => cardActions(m())}
            />
          )}
        </Show>
      }
    >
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
          <Facts
            rows={[
              [
                "Source",
                <>
                  {sourceLabel(props.card)}
                  <Show when={taste()}> · {link("/library/taste", "View Taste")}</Show>
                </>,
              ],
              [
                "Project",
                props.project &&
                  link(`/library/projects?project=${props.project.id}`, props.project.name),
              ],
              // A card made from one item links to it below instead.
              ["Drawn From", !props.card.sourceId && inputs()?.likes?.join(" · ")],
              ["Styles", inputs()?.styles],
              [
                "Model",
                modelOf(props.card, models.isSuccess ? models.data : undefined, props.media?.id),
              ],
              ["Dream's Review", review()],
              ["Failed", props.card.error && "Couldn't make every result."],
            ]}
          />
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
          label="Card Notes"
          value={text()}
          onChange={type}
          placeholder="Tell Dream what to change next time"
        />
      </Section>
      <Show when={props.media}>
        {(m) => (
          <Section title={m().title}>
            <div class="divide-y divide-separator">
              <Facts
                rows={[
                  ["Size", <span class="tabular-nums">{`${m().width} × ${m().height}`}</span>],
                  ["Made", <span class="tabular-nums">{dateTime(m().createdAt)}</span>],
                ]}
              />
            </div>
          </Section>
        )}
      </Show>
    </Sheet>
  );
}
