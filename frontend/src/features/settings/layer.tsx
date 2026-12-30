import { useNavigate, useParams } from "@solidjs/router";
import { Dynamic, type JSX } from "@solidjs/web";
import { createEffect, createSignal, For, Loading, Show, untrack } from "solid-js";

import { browsing } from "../../app/browse/browsing";
import { Guard } from "../../app/pages/guard";
import { beneath, setLayerTitle } from "../../app/pages/pages";
import { leave } from "../../lib/history/back";
import { persisted } from "../../lib/saved/persisted";
import { useFirstFrame, useVisited } from "../../lib/screen/reveal";
import { desktop, inApp, touchOnly } from "../../lib/screen/viewport";
import { documentScroller } from "../../lib/scroll/document-scroll";
import { hasPlugin, useDeployment, useMe } from "../../queries/account/settings";
import { queryClient } from "../../queries/client/client";
import { SectionHeading, SectionTitle, Toolbar } from "../../ui/bars/toolbar";
import { LoadingState } from "../../ui/marks/empty";
import { Icon } from "../../ui/marks/icon";
import { Page } from "../../ui/pages/page";
import { PullIndicator, usePullToRefresh } from "../../ui/pages/pull-to-refresh";
import { HEADER_ROW, Layer, NavItem, SectionMenu } from "../../ui/pages/settings-frame";
import { MOVED, useMoved } from "./moved";
import type { Section } from "./sections";

/**
 * Settings' and Administration's frame: a large modal with its sections beside them on desktop; on
 * phones a full-screen layer whose title picks the section. Sections mount on first visit and stay,
 * keeping their scroll, opened lists and half-typed values.
 */
export function Sections(props: {
  name: string;
  /** Its address, which each section's ID follows. */
  base: string;
  sections: Section[];
  /** The section it opens on before any visit. */
  first: string;
  /** A bar under the header. */
  notice?: JSX.Element;
  /** Reads what the section shows again when pulled down on a touch screen. */
  onRefresh?: () => Promise<unknown>;
  children?: JSX.Element;
}) {
  const [bodies, setBodies] = createSignal<Record<string, HTMLElement>>({});
  const params = useParams<{ section?: string }>();
  const navigate = useNavigate();
  useMoved();
  const me = useMe();
  const deployment = useDeployment();
  // A layer keeps the one address.
  const [last, saveLast] = untrack(() => persisted(props.base.slice(1), { section: props.first }));
  const visible = () =>
    props.sections.filter(
      (s) =>
        (!s.accounts || !deployment.data?.singleUser) &&
        (!s.agent || deployment.data?.agent) &&
        (!s.feature || me.data?.access.features?.[s.feature] !== false) &&
        (!s.plugins || s.plugins.some((p) => hasPlugin(me, p))) &&
        (!s.keyboard || !touchOnly),
    );
  /** The sections under one heading, or apart from them, in turn. */
  const runs = () =>
    visible().reduce<Section[][]>((all, s) => {
      const run = all.at(-1);
      if (run && run[0]!.group === s.group && !run[0]!.apart === !s.apart) run.push(s);
      else all.push([s]);
      return all;
    }, []);
  const current = () =>
    visible().find((s) => s.id === params.section) ??
    visible().find((s) => s.id === last.section) ??
    visible()[0];
  // An address naming no section here takes that of the one shown, once what shows is known.
  createEffect(
    () => {
      const at = `${props.base}/${params.section}`;
      return params.section &&
        !MOVED[at] &&
        me.isSuccess &&
        !deployment.isPending &&
        current()?.id !== params.section
        ? current()?.id
        : undefined;
    },
    (id) => {
      if (id) navigate(`${props.base}/${id}`, { replace: true });
    },
  );
  createEffect(
    () => [...new Set([current()?.title, props.name])].filter(Boolean).join(" · "),
    (title) => {
      setLayerTitle(title);
      return () => setLayerTitle(undefined);
    },
  );
  createEffect(current, (section) => {
    const reads = section?.reads;
    if (!reads) return;
    const read = () => {
      if (document.hidden) return;
      for (const queryKey of reads) void queryClient.invalidateQueries({ queryKey });
    };
    read();
    document.addEventListener("visibilitychange", read);
    return () => document.removeEventListener("visibilitychange", read);
  });
  const body = () => bodies()[current()?.id ?? ""];
  const pull = usePullToRefresh(
    () => (desktop() ? body() : documentScroller()),
    () => props.onRefresh?.(),
    () => !props.onRefresh || !!browsing(),
    body,
  );
  // A section mounts a frame after the layer, in a task of its own.
  const framed = useFirstFrame();
  const { seen, visit } = useVisited(() => current()?.id);
  const open = (id: string) => {
    visit(id);
    saveLast({ section: id });
    navigate(`${props.base}/${id}`, { replace: true });
  };
  return (
    <Layer
      label={props.name}
      title={
        desktop() ? (
          props.name
        ) : (
          <SectionMenu
            name={props.name}
            sections={visible()}
            current={current()?.id}
            onSelect={open}
          />
        )
      }
      onClose={() => leave(() => navigate(beneath(), { replace: true }))}
      scroller={body}
      place={() => current()?.id ?? ""}
      covered={!!browsing()}
      notice={props.notice}
    >
      <Guard what={props.name}>
        <Loading
          fallback={
            <div class="flex flex-1">
              <LoadingState label={`Loading ${props.name}`} />
            </div>
          }
        >
          <Show when={desktop()}>
            <nav
              aria-label={`${props.name} Sections`}
              class="flex min-h-0 w-60 flex-none flex-col pane px-3 pb-3"
            >
              <For each={runs()} keyed={(run) => run[0]!.id}>
                {(run) => (
                  <div
                    class={[
                      "space-y-0.5",
                      // Clear of the layer's title, as the headings after it are of the rows above them.
                      run()[0]!.group && "first:pt-2",
                      run()[0]!.apart ? "border-t border-separator pt-2" : "mb-4",
                    ]}
                  >
                    <Show when={run()[0]!.group}>
                      <h3 class="px-3 pb-1 text-xs font-medium text-muted">{run()[0]!.group}</h3>
                    </Show>
                    <For each={run()} keyed={(s) => s.id}>
                      {(s) => (
                        <NavItem
                          label={s().title}
                          icon={<Icon of={s().icon} />}
                          current={current()?.id === s().id}
                          onClick={() => open(s().id)}
                          href={`${props.base}/${s().id}`}
                        />
                      )}
                    </For>
                  </div>
                )}
              </For>
            </nav>
          </Show>
          <For each={visible()} keyed={(s) => s.id}>
            {(s) => (
              <Show when={framed() && seen(s().id)}>
                <div
                  ref={(el) => setBodies((all) => ({ ...all, [s().id]: el }))}
                  class={[
                    "min-h-0 flex-1 flex-col pane pb-(--safe-bottom)",
                    "not-has-[[data-section-toolbar]]:pt-4 md:not-has-[[data-section-toolbar]]:pt-0",
                    HEADER_ROW,
                    current()?.id === s().id ? "flex" : "hidden",
                  ]}
                >
                  <Show when={current()?.id === s().id}>
                    <PullIndicator
                      distance={pull.distance()}
                      ready={pull.ready()}
                      refreshing={pull.refreshing()}
                    />
                  </Show>
                  {/* The dialog is as wide as a column reads, so every section shares its edges there. */}
                  <Page
                    width={desktop() && !inApp ? "full" : "reading"}
                    class="flex flex-1 flex-col"
                  >
                    {/* Plays again each time its section shows. Its one gap parts every page's boxes. */}
                    <div class="group/section flex flex-1 animate-view-enter flex-col space-y-5">
                      {/* A section without a toolbar, or still loading, shows the same row with its title alone. */}
                      <Show when={desktop()}>
                        <Toolbar
                          noun={s().title}
                          class="group-has-[[data-section-toolbar]]/section:hidden"
                          start={<SectionHeading>{s().title}</SectionHeading>}
                        />
                      </Show>
                      <SectionTitle value={() => s().title}>
                        <Loading fallback={<LoadingState label={`Loading ${s().title}`} />}>
                          <Guard what={s().title}>
                            <Dynamic component={s().view} />
                          </Guard>
                        </Loading>
                      </SectionTitle>
                    </div>
                  </Page>
                </div>
              </Show>
            )}
          </For>
          {props.children}
        </Loading>
      </Guard>
    </Layer>
  );
}
