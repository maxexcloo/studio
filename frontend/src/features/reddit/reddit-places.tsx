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
import { createSignal } from "solid-js";

import type { RedditSubredditInfo } from "../../data/plugins/reddit/queries";
import { compact } from "../../lib/format";
import { collate } from "../../lib/sort";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { useHides } from "../browse/hides";
import { hiddenPlace, PlaceMenu, titled } from "../browse/place-menu";
import { SAVED_LIST, setAsking, type Reddit } from "./reddit-actions";
import { ImportExport } from "./reddit-feed";
import { go, open, prefs, spot } from "./reddit-state";
import { feedPlace, HOME, memberLabel, memberOf, memberPath, placeLabel, SAVED } from "./redlib";

const HOMES: Record<string, IconNode> = { "": House, "/r/popular": TrendingUp, "/r/all": Globe };

/**
 * Where Reddit is, opening every place it can go in sections, as the gallery's View: Reddit's own,
 * the subreddits followed, the saved posts and their collections, the account's feeds, subreddits
 * and users A–Z, then those opened lately. Each lists the kind of post shown; the search goes
 * anywhere else. Each place is a link, so it opens in a new tab too.
 */
export function PlacesMenu(props: {
  reddit: Reddit;
  about?: RedditSubredditInfo;
  /** How many saved posts show, as the gallery counts a view. */
  count?: number;
}) {
  const [sharing, setSharing] = createSignal(false);
  const hides = useHides("reddit");
  const here = () => spot().place.toLowerCase();
  const onSaved = () => spot().place === SAVED;
  const collections = () => props.reddit.collections().filter((c) => c !== SAVED_LIST);
  const title = () => {
    // A collection goes with its last post, and the title returns to every saved post.
    if (onSaved()) return props.reddit.collections().includes(spot().list) ? spot().list : "Saved";
    const named = placeLabel(spot().place, props.reddit.places());
    return spot().q && (spot().everywhere || !spot().place) ? "All of Reddit" : named;
  };
  const row = (place: string, label: string, icon: IconNode, hint?: number): MenuItem => {
    const m = memberOf(place);
    const sub = place.startsWith("/r/") && place.slice(3);
    return {
      label,
      icon: <Icon of={icon} />,
      hint: hint ? String(hint) : undefined,
      checked: here() === place.toLowerCase() && !(place === SAVED && spot().list),
      // The front page and saved posts open from Reddit itself.
      href: m || sub ? `/browse/reddit${place}` : undefined,
      onSelect: () => open(place),
    };
  };
  const known = (place: string) =>
    props.reddit.places().some((f) => feedPlace(f).toLowerCase() === place.toLowerCase()) ||
    (!!memberOf(place) && props.reddit.follows(memberOf(place)!)) ||
    place in HOME;
  const places = (): MenuItem[] => [
    ...Object.entries(HOME).map(([place, label]) => row(place, label, HOMES[place]!)),
    // Every subreddit followed, as one feed.
    ...props.reddit
      .places()
      .filter((f) => f.id === "following")
      .map((f) => row(feedPlace(f), f.name, Star, f.subreddits?.length)),
    row(SAVED, "Saved", Bookmark, props.reddit.saved().size),
    ...titled(
      "Collections",
      collections().map((c) => ({
        label: c,
        icon: <Icon of={Bookmark} />,
        checked: onSaved() && spot().list === c,
        onSelect: () => go({ place: SAVED, list: c }),
      })),
    ),
    ...titled(
      "Feeds",
      props.reddit
        .feeds()
        .toSorted((a, b) => collate(a.name, b.name))
        .map((f) => {
          const whole = row(feedPlace(f), f.name, f.user ? User : Layers, f.subreddits?.length);
          if (f.user) return whole;
          const subs = f.subreddits ?? [];
          // A feed opens whole or one subreddit at a time.
          return {
            label: f.name,
            icon: whole.icon,
            hint: whole.hint,
            checked: whole.checked,
            items: [
              { ...whole, label: "Open Feed", icon: undefined, hint: undefined },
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
    ...hiddenPlace("reddit", hides.items(), {
      post: "Posts",
      subreddit: "Subreddits",
      user: "Users",
    }),
  ];
  // Making a feed, and moving them between Studios.
  const actions = (): MenuItem[] => [
    {
      label: "Import & Export…",
      icon: <Icon of={Import} />,
      divider: true,
      onSelect: () => setSharing(true),
    },
    { label: "New Feed…", icon: <Icon of={Plus} />, onSelect: () => newFeed() },
  ];
  const newFeed = () => setAsking({ feed: { subreddits: [] } });
  return (
    <>
      <PlaceMenu
        title={title()}
        count={onSaved() ? props.count : undefined}
        image={!spot().q ? props.about?.icon : undefined}
        detail={
          spot().q || !props.about
            ? undefined
            : props.about.karma
              ? `${compact(props.about.karma)} karma`
              : props.about.members
                ? `${compact(props.about.members)} members`
                : undefined
        }
        items={() => [...places(), ...actions()]}
      />
      <ImportExport reddit={props.reddit} open={sharing()} onClose={() => setSharing(false)} />
    </>
  );
}
