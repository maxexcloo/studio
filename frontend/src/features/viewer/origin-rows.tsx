import { useNavigate } from "@solidjs/router";
import { Show } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { follow } from "../../lib/link";
import { runTitle } from "../../queries/runs";
import { hasPlugin, useMe } from "../../queries/settings";
import { Button } from "../../ui/button";
import { Row } from "../../ui/row";
import { originName } from "../gallery/origins";
import { GALLERIES, narrow, type Kind } from "../gallery/state";
import { useOriginThread } from "./origin";

const link = "underline underline-offset-2";

/** Details' origin rows: where the item came from, linking to its chat, run and comparison. */
export function OriginRows(props: { item: StoreMedia }) {
  const navigate = useNavigate();
  const me = useMe();
  const originThread = useOriginThread();
  const thread = () => originThread(props.item);
  const kind = () => props.item.kind as Kind;
  // A run's or a chat's results, in the gallery narrowed to them.
  const inGallery = (t: Parameters<typeof narrow>[1]) => {
    narrow(kind(), t);
    navigate(GALLERIES[kind()]);
  };
  return (
    <>
      <Row dense label="From">
        <Show
          when={thread()}
          fallback={
            originName(props.item.origin) +
            (props.item.originDetail ? ` · ${props.item.originDetail}` : "")
          }
        >
          {(t) => (
            <a
              href={t().href}
              // The web's open in a new tab; the router follows the rest.
              target={t().href.startsWith("/") ? undefined : "_blank"}
              rel="noreferrer"
              title={t().label}
              class={link}
            >
              {originName(props.item.origin)}
            </a>
          )}
        </Show>
      </Row>
      <Show when={props.item.setId}>
        {(id) => (
          <Row dense label="Run">
            <Button
              as="a"
              href={GALLERIES[kind()]}
              size="sm"
              variant="secondary"
              onClick={(e: MouseEvent) =>
                // oxlint-disable-next-line solid/reactivity -- a click calls it
                follow(e, () =>
                  inGallery({
                    // A chat's run keeps its chat, so the chip offers Whole Chat as a reply's link does.
                    ...(props.item.origin === "chat" &&
                      props.item.originRef &&
                      !props.item.originRef.startsWith("trail:") && {
                        thread: {
                          origin: ["chat"],
                          ref: props.item.originRef,
                          title: props.item.originDetail,
                        },
                      }),
                    set: { id: id(), title: runTitle(props.item) },
                  }),
                )
              }
            >
              {props.item.origin === "chat" ? "Results From This Turn" : "Show Run"}
            </Button>
          </Row>
        )}
      </Show>
      <Show when={hasPlugin(me, "chat") && props.item.origin === "chat" && props.item.originRef}>
        {(ref) => (
          <Row dense label="Chat">
            <Button
              as="a"
              href={`${GALLERIES[kind()]}?origin=chat&origin-ref=${ref()}&title=${encodeURIComponent(props.item.originDetail ?? "")}`}
              size="sm"
              variant="secondary"
            >
              Results From This Chat
            </Button>
          </Row>
        )}
      </Show>
      <Show when={hasPlugin(me, "compare") && props.item.comparisonId}>
        {(id) => (
          <Row dense label="Comparison">
            <Button as="a" href={`/compare/${id()}`} size="sm" variant="secondary">
              Open Comparison
            </Button>
          </Row>
        )}
      </Show>
    </>
  );
}
