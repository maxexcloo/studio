import {
  Bookmark,
  Globe,
  House,
  Import,
  Layers,
  Plus,
  Rss,
  Star,
  TrendingUp,
  User,
  type IconNode,
} from "lucide";
import { createSignal, Show } from "solid-js";

import type { RedditSubredditInfo } from "../../data/plugins/reddit/queries";
import { compact } from "../../lib/format";
import { collate } from "../../lib/sort";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { setAsking, type Reddit } from "./reddit-actions";
import { ImportExport } from "./reddit-feed";
import { open, prefs, spot } from "./reddit-state";
import { feedPlace, HOME, memberLabel, memberOf, memberPath, placeLabel, SAVED } from "./redlib";

const HOMES: Record<string, IconNode> = { "": House, "/r/popular": TrendingUp, "/r/all": Globe };

/**
 * Where Reddit is, opening every place it can go in its groups: Reddit's own and the saved posts,
 * the account's feeds, subreddits and users A–Z, then those opened lately. The search goes anywhere else.
 * Each place is a link, so it opens in a new tab too.
 */
export function PlacesMenu(props: { reddit: Reddit; title: string; about?: RedditSubredditInfo }) {
  const [sharing, setSharing] = createSignal(false);
  const here = () => spot().place.toLowerCase();
  const row = (place: string, label: string, icon: IconNode, hint?: number): MenuItem => {
    const m = memberOf(place);
    const feed = place.startsWith("/r/") && place.slice(3);
    return {
      label,
      icon: <Icon of={icon} />,
      hint: hint ? String(hint) : undefined,
      checked: here() === place.toLowerCase(),
      // The front page and saved posts open from Reddit itself.
      href: m || feed ? `/browse/reddit${place}` : undefined,
      onSelect: () => open(place),
    };
  };
  const titled = (title: string, rows: MenuItem[]) =>
    rows.map((r, i) => (i ? r : { ...r, section: title }));
  const known = (place: string) =>
    props.reddit.places().some((f) => feedPlace(f).toLowerCase() === place.toLowerCase()) ||
    (!!memberOf(place) && props.reddit.follows(memberOf(place)!)) ||
    place in HOME;
  const home = (): MenuItem[] => [
    ...Object.entries(HOME).map(([place, label]) => row(place, label, HOMES[place]!)),
    row(SAVED, "Saved", Bookmark, props.reddit.saved().size),
    // Every subreddit followed, as one feed.
    ...props.reddit
      .places()
      .filter((f) => f.id === "following")
      .map((f) => row(feedPlace(f), f.name, Star, f.subreddits?.length)),
  ];
  const lists = (): MenuItem[] => [
    ...titled(
      "Feeds",
      props.reddit
        .feeds()
        .toSorted((a, b) => collate(a.name, b.name))
        .map((f) => {
          const whole = row(feedPlace(f), f.name, f.user ? User : Layers, f.subreddits?.length);
          if (f.user) return whole;
          const subs = f.subreddits ?? [];
          // A feed opens whole or one subreddit at a time, and is edited from here too.
          return {
            label: f.name,
            icon: whole.icon,
            hint: whole.hint,
            checked: whole.checked,
            items: [
              { ...whole, label: "Open Feed", icon: undefined, hint: undefined },
              {
                label: "Edit Feed…",
                onSelect: () => setAsking({ feed: { id: f.id, name: f.name, subreddits: subs } }),
              },
              ...subs.toSorted(collate).map((name, i) => ({
                ...row(`/r/${name}`, `r/${name}`, Rss),
                icon: undefined,
                divider: !i,
              })),
            ],
          };
        }),
    ),
    ...titled(
      "Subreddits",
      props.reddit.members("subreddit").map((m) => row(memberPath(m), memberLabel(m), Rss)),
    ),
    ...titled(
      "Users",
      props.reddit.members("user").map((m) => row(memberPath(m), memberLabel(m), User)),
    ),
    ...titled(
      "Recent",
      prefs.recent
        .filter((p) => !known(p))
        .slice(0, 5)
        .map((p) => row(p, placeLabel(p), p.startsWith("/user/") ? User : Rss)),
    ),
  ];
  // Home is headed only once another list follows it.
  const items = (): MenuItem[] => [
    ...(lists().length ? titled("Home", home()) : home()),
    ...lists(),
    {
      label: "Import & Export…",
      icon: <Icon of={Import} />,
      divider: true,
      onSelect: () => setSharing(true),
    },
    {
      label: "New Feed…",
      icon: <Icon of={Plus} />,
      onSelect: () => setAsking({ feed: { subreddits: [] } }),
    },
  ];
  return (
    <>
      <Show when={!spot().q && props.about?.icon}>
        <img src={props.about!.icon} alt="" class="size-8 shrink-0 rounded-full" />
      </Show>
      <Menu
        label="Places"
        placement="bottom-start"
        items={items}
        trigger={(p) => (
          <Button
            {...p}
            variant="ghost"
            menu
            aria-label={`Places: ${props.title}`}
            class="h-auto min-h-9 min-w-0 shrink justify-start gap-1 px-2 py-0 text-left"
          >
            <span class="min-w-0">
              <span class="block truncate text-base leading-5 font-semibold">{props.title}</span>
              <Show when={!spot().q && props.about?.members}>
                <span class="block truncate text-xs leading-4 font-normal text-muted tabular-nums">
                  {compact(props.about!.members)} members
                </span>
              </Show>
            </span>
          </Button>
        )}
      />
      <ImportExport reddit={props.reddit} open={sharing()} onClose={() => setSharing(false)} />
    </>
  );
}
