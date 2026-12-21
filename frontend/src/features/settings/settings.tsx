import { useNavigate, useParams } from "@solidjs/router";
import { Dynamic } from "@solidjs/web";
import { ChevronRight } from "lucide";
import { For, Loading, Show } from "solid-js";

import { leave } from "../../lib/back";
import { persisted } from "../../lib/persisted";
import { desktop, touchOnly } from "../../lib/viewport";
import { hasPlugin, useDeployment, useMe } from "../../queries/settings";
import { LoadingState } from "../../ui/empty";
import { Guard } from "../../ui/guard";
import { Icon } from "../../ui/icon";
import { Layer, NavItem } from "../../ui/layer";
import { Page } from "../../ui/page";
import { page } from "../shell/pages";
import { type Section, SECTIONS } from "./sections";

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
        (s.group !== "Admin" || me.data?.role === "administrator") &&
        (!s.accounts || !deployment.data?.singleUser) &&
        (!s.plugins || s.plugins.some((p) => hasPlugin(me, p))) &&
        (!s.keyboard || !touchOnly),
    );
  const group = (name: Section["group"]) => visible().filter((s) => s.group === name);
  /** The section at the address; /settings/admin is Admin's first. */
  const named = () =>
    params.section === "admin" ? group("Admin")[0] : visible().find((s) => s.id === params.section);
  const current = () =>
    named() ??
    (desktop() ? (visible().find((s) => s.id === last.section) ?? visible()[0]) : undefined);
  const open = (id: string) => {
    saveLast({ section: id });
    navigate(`/settings/${id}`, { replace: desktop() });
  };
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
      title={(!desktop() && named()?.title) || "Settings"}
      onClose={() => leave(() => navigate(`/${page()}`, { replace: true }))}
      onBack={
        !desktop() && named()
          ? () => leave(() => navigate("/settings", { replace: true }))
          : undefined
      }
      scroller={() => [list, body].find((el) => el?.isConnected)}
      place={() => current()?.id ?? ""}
    >
      <Guard what="Settings">
        <Loading
          fallback={
            <div class="flex flex-1">
              <LoadingState label="Loading Settings" />
            </div>
          }
        >
          <Show when={desktop() || !current()}>
            <nav
              ref={list}
              aria-label="Settings Sections"
              class="flex min-h-0 flex-1 flex-col pane max-md:animate-view-enter px-3 pt-3 pb-(--safe-bottom) md:w-60 md:flex-none md:pt-0 md:pb-3"
            >
              <For each={["You", "Admin"] as const}>
                {(name) => (
                  <Show when={group(name).length}>
                    <div class="mb-4 space-y-0.5">
                      <h3 class="px-3 pb-1 text-xs font-medium text-muted">{name}</h3>
                      <For each={group(name)}>{item}</For>
                    </div>
                  </Show>
                )}
              </For>
              <div class="space-y-0.5 border-t border-separator pt-2">
                <For each={group("")}>{item}</For>
              </div>
            </nav>
          </Show>
          <Show when={current()}>
            <div
              ref={body}
              class="flex min-h-0 flex-1 flex-col pane pt-4 pb-(--safe-bottom) md:pt-0"
            >
              <Page width="reading" class="flex flex-1 flex-col">
                <Show when={current()} keyed>
                  {(s) => (
                    <div class="flex flex-1 animate-view-enter flex-col space-y-6">
                      <h2 class="hidden px-4 text-lg font-medium md:block">{s.title}</h2>
                      <Loading fallback={<LoadingState label={`Loading ${s.title}`} />}>
                        <Guard what={s.title}>
                          <Dynamic component={s.view} />
                        </Guard>
                      </Loading>
                    </div>
                  )}
                </Show>
              </Page>
            </div>
          </Show>
        </Loading>
      </Guard>
    </Layer>
  );
}
