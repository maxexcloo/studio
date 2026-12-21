import type { JSX } from "@solidjs/web";
import {
  Bookmark,
  Copy,
  Ellipsis,
  Globe,
  House,
  Import,
  Layers,
  ListPlus,
  Pencil,
  Plus,
  Rss,
  StarOff,
  Trash2,
  TrendingUp,
  User,
  type IconNode,
} from "lucide";
import { createSignal, For, Show } from "solid-js";

import type { RedditFeed } from "../../data/plugins/reddit/queries";
import { copy } from "../../lib/clipboard";
import { reorder } from "../../lib/drag";
import { Button } from "../../ui/button";
import { Confirm } from "../../ui/confirm";
import { Icon } from "../../ui/icon";
import { NavItem } from "../../ui/layer";
import { Menu, type MenuItem } from "../../ui/menu";
import { group } from "../../ui/menu-items";
import { setAsking, type Reddit } from "./reddit-actions";
import { ImportExport } from "./reddit-feed";
import { open, prefs, savePrefs, spot } from "./reddit-state";
import {
  feedPlace,
  HOME,
  memberLabel,
  memberOf,
  memberPath,
  placeLabel,
  SAVED,
  type Member,
} from "./redlib";

const HOMES: Record<string, IconNode> = { "": House, "/r/popular": TrendingUp, "/r/all": Globe };

const Section = (props: { title: string; action?: JSX.Element; children: JSX.Element }) => (
  <section class="pt-3">
    <div class="flex min-h-9 items-center justify-between pl-3">
      <h3 class="text-xs text-muted">{props.title}</h3>
      {props.action}
    </div>
    {props.children}
  </section>
);

/** A place's row with its menu, shown on hover with a mouse and always on touch. */
function PlaceRow(props: {
  label: string;
  icon: IconNode;
  place: string;
  onPick: (place: string) => void;
  menu?: MenuItem[];
  hint?: JSX.Element;
  handle?: (el: HTMLElement) => void;
  order?: number;
}) {
  return (
    <div
      class="group/row relative"
      data-order={props.order}
      ref={(el: HTMLElement) => props.handle?.(el)}
    >
      <NavItem
        label={props.label}
        icon={<Icon of={props.icon} />}
        current={spot().place.toLowerCase() === props.place.toLowerCase()}
        onClick={() => props.onPick(props.place)}
        hint={
          <span class={["text-xs text-muted tabular-nums", { "pr-8": !!props.menu }]}>
            {props.hint}
          </span>
        }
      />
      <Show when={props.menu}>
        <div class="absolute inset-y-0 right-0 flex items-center group-focus-within/row:opacity-100 group-hover/row:opacity-100 has-aria-expanded:opacity-100 [@media(hover:hover)]:opacity-0">
          <Menu
            label={props.label}
            items={props.menu!}
            trigger={(p) => (
              <Button {...p} variant="ghost" size="sm" label={`${props.label} Options`}>
                <Icon of={Ellipsis} />
              </Button>
            )}
          />
        </div>
      </Show>
    </div>
  );
}

/**
 * Every place Reddit can show: its own, the account's saved posts, its feeds in their order (dragged
 * to reorder), its subreddits and users, and those opened lately.
 */
export function Places(props: { reddit: Reddit; onPick?: () => void }) {
  const [sharing, setSharing] = createSignal(false);
  const [deleting, setDeleting] = createSignal<RedditFeed>();
  const pick = (place: string) => {
    open(place);
    props.onPick?.();
  };
  const first = (place: string): MenuItem => ({
    label: "Open First",
    icon: <Icon of={House} />,
    checked: prefs.home === place,
    onSelect: () => savePrefs({ home: prefs.home === place ? "" : place }),
  });
  // A drag shows each step at once and saves once it rests.
  let timer = 0;
  const [dragged, setDragged] = createSignal<RedditFeed[]>();
  const feeds = () => dragged() ?? props.reddit.feeds();
  const move = (from: number, to: number) => {
    if (to >= feeds().length) return;
    const next = [...feeds()];
    next.splice(to, 0, ...next.splice(from, 1));
    setDragged(next);
    clearTimeout(timer);
    timer = window.setTimeout(() => {
      void props.reddit.saveFeeds(next);
      setDragged(undefined);
    }, 500);
  };
  const feedMenu = (f: RedditFeed): MenuItem[] => [
    first(feedPlace(f)),
    ...(f.user
      ? []
      : [
          ...group([
            {
              label: "Edit Feed…",
              icon: <Icon of={Pencil} />,
              onSelect: () =>
                setAsking({ feed: { id: f.id, name: f.name, subreddits: f.subreddits ?? [] } }),
            },
            {
              label: "Subreddits",
              icon: <Icon of={Rss} />,
              items: (f.subreddits ?? [])
                .toSorted((a, b) => a.localeCompare(b))
                .map((s) => ({ label: `r/${s}`, onSelect: () => pick(`/r/${s}`) })),
            },
          ]),
          ...group([
            {
              label: "Copy as Multireddit",
              icon: <Icon of={Copy} />,
              onSelect: () => void copy((f.subreddits ?? []).join("+")),
            },
          ]),
        ]),
    {
      label: "Delete Feed",
      icon: <Icon of={Trash2} />,
      danger: true,
      divider: true,
      onSelect: () => setDeleting(f),
    },
  ];
  const memberMenu = (m: Member): MenuItem[] => [
    first(memberPath(m)),
    ...(m.kind === "subreddit"
      ? group([
          {
            label: "Add to Feed",
            icon: <Icon of={ListPlus} />,
            items: props.reddit.feedItems(m.name),
          },
        ])
      : []),
    {
      label: "Remove",
      icon: <Icon of={StarOff} />,
      danger: true,
      divider: true,
      onSelect: () => props.reddit.follow(m),
    },
  ];
  const known = (place: string) =>
    feeds().some((f) => feedPlace(f).toLowerCase() === place.toLowerCase()) ||
    (!!memberOf(place) && props.reddit.follows(memberOf(place)!)) ||
    place in HOME;
  const recent = () => prefs.recent.filter((p) => !known(p)).slice(0, 5);
  return (
    <nav aria-label="Places">
      <For each={Object.entries(HOME)} keyed={([place]) => place}>
        {(home) => (
          <PlaceRow label={home()[1]} icon={HOMES[home()[0]]!} place={home()[0]} onPick={pick} />
        )}
      </For>
      <PlaceRow
        label="Saved"
        icon={Bookmark}
        place={SAVED}
        onPick={pick}
        hint={props.reddit.saved().size || undefined}
      />
      <Section
        title="Feeds"
        action={
          <Button
            variant="ghost"
            size="sm"
            label="New Feed"
            onClick={() => setAsking({ feed: { subreddits: [] } })}
          >
            <Icon of={Plus} />
          </Button>
        }
      >
        <Show
          when={feeds().length}
          fallback={<p class="px-3 pb-1 text-xs text-muted">Browse several subreddits as one.</p>}
        >
          <div data-reorder>
            <For each={feeds()} keyed={(f) => f.id}>
              {(f, i) => (
                <PlaceRow
                  label={f().name}
                  icon={f().user ? User : Layers}
                  place={feedPlace(f())}
                  onPick={pick}
                  menu={feedMenu(f())}
                  hint={f().user ? undefined : f().subreddits?.length}
                  order={i()}
                  handle={(el) => reorder(el, { at: i, move, hold: true })}
                />
              )}
            </For>
          </div>
        </Show>
      </Section>
      <For
        each={
          [
            ["Subreddits", "subreddit"],
            ["Users", "user"],
          ] as const
        }
        keyed={([title]) => title}
      >
        {(kind) => (
          <Show when={props.reddit.members(kind()[1]).length}>
            <Section title={kind()[0]}>
              <For each={props.reddit.members(kind()[1])} keyed={(m) => m.name}>
                {(m) => (
                  <PlaceRow
                    label={memberLabel(m())}
                    icon={kind()[1] === "user" ? User : Rss}
                    place={memberPath(m())}
                    onPick={pick}
                    menu={memberMenu(m())}
                  />
                )}
              </For>
            </Section>
          </Show>
        )}
      </For>
      <Show when={recent().length}>
        <Section title="Recent">
          <For each={recent()} keyed={(p) => p}>
            {(p) => (
              <PlaceRow
                label={placeLabel(p())}
                icon={p().startsWith("/user/") ? User : Rss}
                place={p()}
                onPick={pick}
              />
            )}
          </For>
        </Section>
      </Show>
      <div class="pt-3">
        <Button variant="ghost" size="sm" class="text-muted" onClick={() => setSharing(true)}>
          <Icon of={Import} />
          Import & Export
        </Button>
      </div>
      <ImportExport reddit={props.reddit} open={sharing()} onClose={() => setSharing(false)} />
      <Confirm
        open={!!deleting()}
        onOpenChange={(o) => !o && setDeleting(undefined)}
        title="Delete Feed"
        action="Delete"
        danger
        onConfirm={() =>
          void props.reddit.saveFeeds(props.reddit.feeds().filter((f) => f.id !== deleting()?.id))
        }
      >
        {`“${deleting()?.name}” is removed from your feeds.`}
      </Confirm>
    </nav>
  );
}
