import { useNavigate } from "@solidjs/router";
import { Show } from "solid-js";

import type { StoreMedia } from "../../api/types.gen";
import { Button } from "../../ui/button";
import { Row } from "../../ui/row";
import { GALLERIES, narrow, type Kind } from "../gallery/state";
import { ORIGINS, useOriginThread } from "./origin";

const link = "underline underline-offset-2";

/** Details' origin rows: where the item came from, linking to its chat, run and comparison. */
export function OriginRows(props: { item: StoreMedia }) {
  const navigate = useNavigate();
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
      <p class="py-1 text-sm">
        <Show
          when={thread()}
          fallback={
            (ORIGINS[props.item.origin] ?? props.item.origin) +
            (props.item.originDetail ? ` · ${props.item.originDetail}` : "")
          }
        >
          {(t) => (
            <Show
              when={t().href}
              fallback={
                <button type="button" class={link} title={t().label} onClick={() => t().open?.()}>
                  {ORIGINS[props.item.origin] ?? props.item.origin}
                </button>
              }
            >
              <a href={t().href} target="_blank" rel="noreferrer" title={t().label} class={link}>
                {ORIGINS[props.item.origin] ?? props.item.origin}
              </a>
            </Show>
          )}
        </Show>
      </p>
      <Show when={props.item.setId}>
        {(id) => (
          <Row dense label="Run">
            <Button
              size="sm"
              variant="secondary"
              onClick={() =>
                inGallery({
                  set: { id: id(), title: props.item.setTitle || props.item.prompt || "Run" },
                })
              }
            >
              Show Run
            </Button>
          </Row>
        )}
      </Show>
      <Show when={props.item.origin === "chat" && props.item.originRef}>
        {(ref) => (
          <Row dense label="Chat">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => inGallery({ thread: { origin: ["chat"], ref: ref() } })}
            >
              Results From This Chat
            </Button>
          </Row>
        )}
      </Show>
      <Show when={props.item.comparisonId}>
        {(id) => (
          <Row dense label="Comparison">
            <Button size="sm" variant="secondary" onClick={() => navigate(`/compare/${id()}`)}>
              Open Comparison
            </Button>
          </Row>
        )}
      </Show>
    </>
  );
}
