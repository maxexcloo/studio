import { useNavigate } from "@solidjs/router";
import { PenLine } from "lucide";
import { Show } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { follow } from "../../lib/link";
import { runTitle } from "../../queries/runs";
import { hasPlugin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { LongText } from "../../ui/long-text";
import { DetailLink, Row } from "../../ui/row";
import { openRename } from "../gallery/dialogs";
import { originName } from "../gallery/origins";
import { chatOf } from "../gallery/stack";
import { GALLERIES, narrow, openNarrowed, type Kind } from "../gallery/state";
import { useOriginThread } from "./origin";

/** Details' origin rows: where the item came from, linking to its chat, run and comparison. */
export function OriginRows(props: { item: StoreMedia }) {
  const navigate = useNavigate();
  const me = useMe();
  const originThread = useOriginThread();
  const thread = () => originThread(props.item);
  const kind = () => props.item.kind as Kind;
  // A run's or a chat's results, in the gallery narrowed to them.
  const inGallery = (t: Parameters<typeof narrow>[1]) => {
    const k = kind();
    openNarrowed(navigate, k, () => narrow(k, t));
  };
  return (
    <>
      <Row dense label="From">
        <Show
          // A comparison's own row opens it.
          when={props.item.origin === "compare" ? undefined : thread()}
          fallback={
            originName(props.item.origin) +
            (props.item.originDetail ? ` · ${props.item.originDetail}` : "")
          }
        >
          {(t) => (
            <DetailLink
              href={t().href}
              // The web's open in a new tab; the router follows the rest.
              target={t().href.startsWith("/") ? undefined : "_blank"}
              rel="noreferrer"
              title={t().label}
              // oxlint-disable-next-line solid/reactivity -- a click calls it
              onClick={(e: MouseEvent) => t().open && follow(e, t().open!)}
            >
              {/* A trail's steps are the composer's, made on Iterate. */}
              {originName(
                props.item.originRef?.startsWith("trail:") ? "iterate" : props.item.origin,
              )}
              {props.item.origin === "dream" && props.item.originDetail
                ? ` · ${props.item.originDetail}`
                : ""}
            </DetailLink>
          )}
        </Show>
      </Row>
      <Show when={props.item.setId}>
        {(id) => (
          <Row dense label="Run">
            <span class="flex items-center gap-1">
              <DetailLink
                href={GALLERIES[kind()]}
                onClick={(e: MouseEvent) =>
                  // oxlint-disable-next-line solid/reactivity -- a click calls it
                  follow(e, () =>
                    inGallery({
                      // A chat's run keeps its chat, so the chip offers Whole Chat as a reply's link does.
                      thread: chatOf(props.item),
                      set: { id: id(), title: runTitle(props.item) },
                    }),
                  )
                }
              >
                {props.item.origin === "chat" ? "Results From This Run" : "Show Run"}
              </DetailLink>
              <Button
                size="sm"
                variant="ghost"
                label="Run Title & Notes"
                class="-mr-2 opacity-60 transition-opacity hover:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
                onClick={() => openRename(props.item, true)}
              >
                <Icon of={PenLine} />
              </Button>
            </span>
          </Row>
        )}
      </Show>
      {/* What whoever made the run called it and said it was for. */}
      <Show when={props.item.setTitle || props.item.setNotes}>
        <div class="space-y-0.5 py-1.5 text-xs">
          <Show when={props.item.setTitle}>
            <p class="font-medium wrap-break-word text-foreground">{props.item.setTitle}</p>
          </Show>
          <Show when={props.item.setNotes}>
            <LongText of={props.item.id} class="whitespace-pre-line text-muted">
              {props.item.setNotes}
            </LongText>
          </Show>
        </div>
      </Show>
      <Show when={hasPlugin(me, "chat") && props.item.origin === "chat" && props.item.originRef}>
        {(ref) => (
          <Row dense label="Chat">
            <DetailLink
              href={`${GALLERIES[kind()]}?origin=chat&origin-ref=${ref()}&title=${encodeURIComponent(props.item.originDetail ?? "")}`}
            >
              Results From This Chat
            </DetailLink>
          </Row>
        )}
      </Show>
      <Show when={hasPlugin(me, "compare") && props.item.comparisonId}>
        {(id) => (
          <Row dense label="Comparison">
            <DetailLink href={`/compare/${id()}`}>Open Comparison</DetailLink>
          </Row>
        )}
      </Show>
    </>
  );
}
