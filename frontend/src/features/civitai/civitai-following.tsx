import { ExternalLink, UserCheck, UserPlus } from "lucide";

import { api } from "../../api/client";
import { civitaiKeys } from "../../data/plugins/civitai/queries";
import { useCivitaiFollows } from "../../queries/civitai";
import { queryClient, ready } from "../../queries/client";
import { Chip } from "../../ui/chips";
import { Icon } from "../../ui/icon";
import type { MenuItem } from "../../ui/menu";
import { toast } from "../../ui/toast";
import { view } from "./civitai-options";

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
    <Chip pressed={following.has(props.username)} onClick={() => toggleFollow(props.username)}>
      {following.has(props.username) ? "Following" : "Follow"}
    </Chip>
  );
}

/** Follow or Unfollow for the creator whose listing is on screen. */
export const followAction = (following: Following): MenuItem[] =>
  view.creator && !view.saved
    ? [
        {
          label: following.has(view.creator) ? "Unfollow" : "Follow",
          icon: <Icon of={following.has(view.creator) ? UserCheck : UserPlus} />,
          onSelect: () => toggleFollow(view.creator),
        },
        {
          label: "Open on Civitai",
          icon: <Icon of={ExternalLink} />,
          href: `https://civitai.com/user/${encodeURIComponent(view.creator)}`,
          onSelect: () =>
            void window.open(
              `https://civitai.com/user/${encodeURIComponent(view.creator)}`,
              "_blank",
              "noopener,noreferrer",
            ),
        },
      ]
    : [];
