import { useNavigate, useParams } from "@solidjs/router";
import { Dynamic } from "@solidjs/web";
import { ChevronRight } from "lucide";
import { For, Loading, Show } from "solid-js";

import { persisted } from "../../lib/persisted";
import { desktop, touchOnly } from "../../lib/viewport";
import { hasPlugin, useDeployment, useMe } from "../../queries/settings";
import { LoadingState } from "../../ui/empty";
import { Guard } from "../../ui/guard";
import { Icon } from "../../ui/icon";
import { Layer, NavItem } from "../../ui/layer";
import { Page } from "../../ui/page";
import { page } from "../shell/pages";
import { type Section, SECTIONS, STUDIO } from "./sections";

const [last, saveLast] = persisted("settings", { section: "account" });

/** Settings: a modal with section navigation on desktop; on phones a list of sections, each its own page. */
export default function Settings() {
  let list: HTMLElement | undefined, body: HTMLDivElement | undefined;
  const params = useParams<{ section?: string }>();
  const navigate = useNavigate();
  const me = useMe();
  const deployment = useDeployment();
  const visible = () =>
    SECTIONS.filter(
      (s) =>
        (!s.admin || me.data?.role === "administrator") &&
        (!s.accounts || !deployment.data?.singleUser) &&
        (!s.plugin || hasPlugin(me, s.plugin)) &&
        (!s.keyboard || !touchOnly),
    );
  const current = () =>
    visible().find((s) => s.id === params.section) ??
    (desktop() ? (visible().find((s) => s.id === last.section) ?? visible()[0]) : undefined);
  const open = (id: string) => {
    saveLast({ section: id });
    navigate(`/settings/${id}`, { replace: desktop() });
  };
  const named = () => (desktop() ? undefined : SECTIONS.find((s) => s.id === params.section));
  const item = (s: Section) => (
    <NavItem
      label={s.title}
      icon={<Icon of={s.icon} />}
      current={current()?.id === s.id}
      onClick={() => open(s.id)}
      hint={desktop() ? undefined : <Icon of={ChevronRight} />}
    />
  );
  return (
    <Layer
      label="Settings"
      title={named()?.title ?? "Settings"}
      onClose={() => navigate(`/${page()}`)}
      onBack={named() ? () => navigate("/settings") : undefined}
      scroller={() => [list, body].find((el) => el?.isConnected)}
      place={() => current()?.id ?? ""}
    >
      <Guard what="Settings">
        <Loading
          fallback={
            <div class="flex-1">
              <LoadingState label="Loading Settings" />
            </div>
          }
        >
          <Show when={desktop() || !current()}>
            <nav
              ref={list}
              aria-label="Settings Sections"
              class="flex min-h-0 flex-1 flex-col pane px-3 pt-3 pb-(--safe-bottom) md:w-60 md:flex-none md:pt-0 md:pb-3"
            >
              <div class="space-y-4">
                <div class="space-y-0.5">
                  <h3 class="px-3 pb-1 text-xs font-medium">You</h3>
                  <For each={visible().filter((s) => s.group === "You")}>{item}</For>
                </div>
                <Show when={visible().some((s) => s.group && s.group !== "You")}>
                  <div class="space-y-3">
                    <h3 class="px-3 text-xs font-medium">Studio</h3>
                    <For each={STUDIO.filter((g) => visible().some((s) => s.group === g))}>
                      {(group) => (
                        <div class="space-y-0.5">
                          <h4 class="px-3 pb-1 text-xs text-muted">{group}</h4>
                          <For each={visible().filter((s) => s.group === group)}>{item}</For>
                        </div>
                      )}
                    </For>
                  </div>
                </Show>
              </div>
              <div class="mt-4 space-y-0.5 md:mt-2 md:border-t md:border-separator md:pt-2">
                <For each={visible().filter((s) => !s.group)}>{item}</For>
              </div>
            </nav>
          </Show>
          <Show when={current()} keyed>
            {(s) => (
              <div
                ref={body}
                class="flex min-h-0 flex-1 flex-col pane pt-4 pb-(--safe-bottom) md:pt-0"
              >
                <Page width="reading" class="flex flex-1 flex-col space-y-6">
                  <h2 class="hidden px-4 text-lg font-medium md:block">{s.title}</h2>
                  <Loading fallback={<LoadingState label={`Loading ${s.title}`} />}>
                    <Guard what={s.title}>
                      <Dynamic component={s.view} />
                    </Guard>
                  </Loading>
                </Page>
              </div>
            )}
          </Show>
        </Loading>
      </Guard>
    </Layer>
  );
}
