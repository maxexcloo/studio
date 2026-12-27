import { useNavigate } from "@solidjs/router";
import { Images, MessageSquare, Music } from "lucide";
import { Show } from "solid-js";

import type { SharesSharedLink } from "../../../api/types.gen";
import { dateTime } from "../../../lib/format";
import { useRevokeLink, useSharedLinks } from "../../../queries/shares";
import { Button } from "../../../ui/button";
import { Group, Preview, RecordRow } from "../../../ui/group";
import { Icon } from "../../../ui/icon";
import { toast } from "../../../ui/toast";

const KINDS: Record<string, string> = { audio: "Audio", image: "Image", video: "Video" };
const PAGES: Record<string, string> = { audio: "audio", image: "images", video: "videos" };

/** Where Studio shows what a link opens; a run that has made nothing yet has nowhere. */
const placeOf = (l: SharesSharedLink) => {
  if (l.chatId) return `/chat/${l.chatId}`;
  const page = PAGES[l.mediaKind ?? ""];
  if (!page || !l.media?.length) return undefined;
  return l.kind === "item" ? `/${page}/${l.media[0]}` : `/${page}?ids=${l.media.join(",")}`;
};

/** Every public link this person has shared, with what it opens, when it ends and Revoke. */
export function SharedLinks() {
  const navigate = useNavigate();
  const links = useSharedLinks();
  const revoke = useRevokeLink();
  return (
    <Show when={links.data}>
      {(all) => (
        <Group title="Shared Links">
          <Preview items={all()} empty="No Links">
            {(l) => {
              const cover = l.mediaKind === "audio" ? undefined : l.media?.[0];
              const place = placeOf(l);
              return (
                <RecordRow
                  name={l.title}
                  meta={[
                    l.kind === "chat"
                      ? "Chat"
                      : l.kind === "run"
                        ? "Run"
                        : KINDS[l.mediaKind ?? ""],
                    `Shared ${dateTime(l.createdAt)}`,
                    l.endsAt ? `Ends ${dateTime(l.endsAt)}` : "Ends when revoked",
                  ].join(" · ")}
                  wrapMeta
                  cover={cover}
                  lead={
                    cover ? undefined : (
                      <span class="flex size-10 shrink-0 items-center justify-center rounded-sm bg-default text-muted">
                        <Icon
                          of={
                            l.kind === "chat"
                              ? MessageSquare
                              : l.mediaKind === "audio"
                                ? Music
                                : Images
                          }
                        />
                      </span>
                    )
                  }
                  href={place}
                  onOpen={place ? () => navigate(place) : undefined}
                  trailing={
                    <Button
                      size="sm"
                      variant="secondary"
                      aria-label={`Revoke ${l.title}`}
                      disabled={revoke.isPending}
                      onClick={() =>
                        void revoke.mutate(l.id).then(
                          () => toast.success("Link revoked."),
                          () => {},
                        )
                      }
                    >
                      Revoke
                    </Button>
                  }
                />
              );
            }}
          </Preview>
        </Group>
      )}
    </Show>
  );
}
