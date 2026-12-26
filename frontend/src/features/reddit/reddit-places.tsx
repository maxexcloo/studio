import { Import, Plus } from "lucide";
import { createSignal } from "solid-js";

import type { RedditSubredditInfo } from "../../data/plugins/reddit/queries";
import { compact } from "../../lib/format";
import { collate } from "../../lib/sort";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { group } from "../../ui/menu-items";
import { useHides } from "../browse/hides";
import { hiddenPlace, PlaceMenu, titled } from "../browse/place-menu";
import { LIKED_LIST, setAsking, type Reddit } from "./reddit-actions";
import { ImportExport } from "./reddit-feed";
import { go, open, prefs, spot } from "./reddit-state";
import { feedPlace, HOME, memberLabel, memberOf, memberPath, placeLabel, SAVED } from "./redlib";

/**
 * Where Reddit is, opening every place it can go in sections, as the gallery's View: Reddit's own,
 * the subreddits followed, the liked posts and their collections, the account's feeds, subreddits
 * and users A–Z, then those opened lately. Each lists the kind of post shown; the search goes
 * anywhere else. Each place is a link, so it opens in a new tab too.
 */
export function PlacesMenu(props: {
  reddit: Reddit;
  about?: RedditSubredditInfo;
  /** How many liked posts show, as the gallery counts a view. */
  count?: number;
  /** The current place's own actions: non-destructive rows at the top, destructive rows last. */
  actions?: () => { top: MenuItem[]; danger: MenuItem[] };
}) {
  const [sharing, setSharing] = createSignal(false);
  const hides = useHides("reddit");
  const here = () => spot().place.toLowerCase();
  const onSaved = () => spot().place === SAVED;
  const collections = () => props.reddit.collections().filter((c) => c !== LIKED_LIST);
  const everywhere = () => !onSaved() && !!spot().q && (spot().everywhere || !spot().place);
  const title = () => {
    // A collection goes with its last post, and the title returns to every liked post.
    if (onSaved())
      return props.reddit.collections().includes(spot().list) ? spot().list : LIKED_LIST;
    return everywhere() ? "All of Reddit" : placeLabel(spot().place, props.reddit.places());
  };
  const row = (place: string, label: string, hint?: number): MenuItem => {
    const m = memberOf(place);
    const sub = place.startsWith("/r/") && place.slice(3);
    return {
      label,
      hint: hint ? String(hint) : undefined,
      checked: !everywhere() && here() === place.toLowerCase() && !(place === SAVED && spot().list),
      // The front page and liked posts open from Reddit itself.
      href: m || sub ? `/browse/reddit${place}` : undefined,
      onSelect: () => open(place),
    };
  };
  const known = (place: string) =>
    props.reddit.places().some((f) => feedPlace(f).toLowerCase() === place.toLowerCase()) ||
    (!!memberOf(place) && props.reddit.follows(memberOf(place)!)) ||
    place in HOME;
  const recent = () => prefs.recent.filter((p) => !known(p) && p.toLowerCase() !== here());
  const visiting = () => !onSaved() && (!!memberOf(spot().place) || !known(spot().place));
  const members = (kind: "subreddit" | "user") =>
    props.reddit
      .members(kind)
      .filter((m) => !visiting() || everywhere() || memberPath(m).toLowerCase() !== here())
      .map((m) => row(memberPath(m), memberLabel(m)));
  const placeActions = () => props.actions?.() ?? { top: [], danger: [] };
  const places = (): MenuItem[] => [
    // The place shown comes first, unless it is one of Reddit's own, a feed or the liked posts.
    ...(everywhere()
      ? [{ label: title(), checked: true }]
      : visiting()
        ? [row(spot().place, title())]
        : []),
    ...group(placeActions().top),
    ...Object.entries(HOME).map(([place, label], i) => ({
      ...row(place, label),
      divider: !i,
    })),
    // Every subreddit followed, as one feed.
    ...props.reddit
      .places()
      .filter((f) => f.id === "following")
      .map((f) => row(feedPlace(f), f.name, f.subreddits?.length)),
    row(SAVED, LIKED_LIST, props.reddit.saved().size),
    ...titled(
      "Collections",
      collections().map((c) => ({
        label: c,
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
          const whole = row(feedPlace(f), f.name, f.subreddits?.length);
          if (f.user) return whole;
          const subs = f.subreddits ?? [];
          // A feed opens whole or one subreddit at a time.
          return {
            label: f.name,
            hint: whole.hint,
            checked: whole.checked,
            items: [
              { ...whole, label: "Open Feed", hint: undefined },
              ...subs.toSorted(collate).map((name, i) => ({
                ...row(`/r/${name}`, `r/${name}`),
                divider: !i,
              })),
            ],
          };
        }),
    ),
    ...titled("Subreddits", members("subreddit")),
    ...titled("Users", members("user")),
    ...titled(
      "Recent",
      recent()
        .slice(0, 5)
        .map((p) => row(p, placeLabel(p))),
    ),
    ...hiddenPlace("reddit", hides.items(), {
      post: "Posts",
      subreddit: "Subreddits",
      user: "Users",
    }),
  ];
  // Making a feed, and moving them between Studios, with deleting the current place last.
  const actions = (): MenuItem[] => [
    {
      label: "Import & Export…",
      icon: <Icon of={Import} />,
      divider: true,
      onSelect: () => setSharing(true),
    },
    { label: "New Feed…", icon: <Icon of={Plus} />, onSelect: () => newFeed() },
    ...group(placeActions().danger),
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
