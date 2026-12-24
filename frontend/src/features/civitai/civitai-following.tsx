import { UserCheck, UserPlus } from "lucide";
import { Show } from "solid-js";

import { api } from "../../api/client";
import { civitaiKeys } from "../../data/plugins/civitai/queries";
import { useCivitaiFollows } from "../../queries/civitai";
import { queryClient, ready } from "../../queries/client";
import { Button } from "../../ui/button";
import { ToggleChip } from "../../ui/chips";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { byLabel } from "../../ui/menu-items";
import { toast } from "../../ui/toast";
import { showOnly, view } from "./civitai-options";

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
/** Whether a creator is followed, as last read: a menu asks as it opens. */
export const followed = (username: string) =>
  !!queryClient
    .getQueryData<{ items: string[] | null }>(civitaiKeys.follows)
    ?.items?.some((n) => same(n, username));
/** Follows a creator, or stops. */
export const toggleFollow = (username: string) =>
  void api
    .request(
      followed(username)
        ? "DELETE /api/plugins/civitai/follows/{username}"
        : "PUT /api/plugins/civitai/follows/{username}",
      { params: { username } },
    )
    .then(
      (r) => void queryClient.setQueryData(civitaiKeys.follows, r),
      () => void toast.error("Couldn't change who you follow"),
    );

/** The creators the account follows, which Studio keeps as Civitai's own follows need its sign-in. */
export function useFollowing() {
  const follows = useCivitaiFollows();
  const names = () => ready(follows) ?? [];
  // Read with the list, so what shows it follows a change.
  return { names, has: (username: string) => names().some((n) => same(n, username)) };
}
export type Following = ReturnType<typeof useFollowing>;

/** Follow beside a creator's name in Details. */
export function FollowChip(props: { username: string }) {
  const following = useFollowing();
  return (
    <ToggleChip
      pressed={following.has(props.username)}
      onChange={() => toggleFollow(props.username)}
    >
      {following.has(props.username) ? "Following" : "Follow"}
    </ToggleChip>
  );
}

/**
 * Followed creators behind one button on a listing: the newest from all of them, each one to open,
 * A–Z, then Follow or Unfollow for the creator on screen. With no one followed, that is its own button.
 */
export function FollowingMenu(props: { following: Following }) {
  const here = () => (view.tab === "saved" ? "" : view.creator);
  const tab = () => (view.tab === "saved" ? "models" : view.tab);
  const items = (): MenuItem[] => [
    {
      label: "Newest From All",
      checked: view.following,
      onSelect: () => showOnly({ tab: tab(), following: true }),
    },
    ...byLabel(
      props.following.names().map((name) => ({
        label: name,
        checked: same(name, here()),
        onSelect: () => showOnly({ tab: tab(), creator: name }),
      })),
    ).map((row, i) => ({ ...row, divider: !i })),
    ...(here()
      ? [
          {
            divider: true,
            label: `${props.following.has(here()) ? "Unfollow" : "Follow"} ${here()}`,
            icon: <Icon of={UserPlus} />,
            onSelect: () => toggleFollow(here()),
          },
        ]
      : []),
  ];
  return (
    <Show
      when={props.following.names().length}
      fallback={
        <Show when={here()}>
          <Button variant="ghost" label="Follow" onClick={() => toggleFollow(here())}>
            <Icon of={UserPlus} />
          </Button>
        </Show>
      }
    >
      <Menu
        label="Following"
        items={items}
        trigger={(p) => (
          <Button
            {...p}
            variant="ghost"
            label="Following"
            aria-pressed={
              view.following || (!!here() && props.following.has(here())) ? "true" : "false"
            }
          >
            <Icon of={UserCheck} />
          </Button>
        )}
      />
    </Show>
  );
}
