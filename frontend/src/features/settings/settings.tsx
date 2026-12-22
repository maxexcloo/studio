import { useNavigate, useParams, useSearchParams } from "@solidjs/router";
import { Dynamic } from "@solidjs/web";
import { createEffect, For, Loading, Show } from "solid-js";

import { leave } from "../../lib/back";
import { persisted } from "../../lib/persisted";
import { useVisited } from "../../lib/reveal";
import { desktop, touchOnly } from "../../lib/viewport";
import { hasPlugin, useDeployment, useMe } from "../../queries/settings";
import { LoadingState } from "../../ui/empty";
import { Guard } from "../../ui/guard";
import { Icon } from "../../ui/icon";
import { Layer, NavItem, SectionMenu } from "../../ui/layer";
import { Page } from "../../ui/page";
import { beneath } from "../shell/pages";
import { MOVED, type Section, SECTIONS } from "./sections";

const [last, saveLast] = persisted("settings", { section: "account" });

/**
 * Settings: a large modal with its sections beside them on desktop; on phones a full-screen layer
 * whose title picks the section. Sections mount on first visit and stay, keeping their scroll,
 * opened lists and half-typed values.
 */
export default function Settings() {
  const bodies = new Map<string, HTMLElement>();
  const params = useParams<{ section?: string }>();
  const [search] = useSearchParams<{ section?: string }>();
  const navigate = useNavigate();
  // An old link, by its path or ?section=, lands on the section's new address.
  createEffect(
    () => MOVED[params.section ?? search.section ?? ""],
    (id) => void (id && navigate(`/settings/${id}`, { replace: true })),
  );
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
  const current = () => named() ?? visible().find((s) => s.id === last.section) ?? visible()[0];
  const { seen, visit } = useVisited(() => current()?.id);
  const open = (id: string) => {
    visit(id);
    saveLast({ section: id });
    navigate(`/settings/${id}`, { replace: true });
  };
  const item = (s: Section) => (
    <NavItem
      label={s.title}
      icon={<Icon of={s.icon} />}
      current={current()?.id === s.id}
      onClick={() => open(s.id)}
      href={`/settings/${s.id}`}
    />
  );
  return (
    <Layer
      label="Settings"
      title={
        desktop() ? (
          "Settings"
        ) : (
          <SectionMenu
            name="Settings"
            sections={visible()}
            current={current()?.id}
            onSelect={open}
          />
        )
      }
      onClose={() => leave(() => navigate(beneath(), { replace: true }))}
      scroller={() => bodies.get(current()?.id ?? "")}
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
          <Show when={desktop()}>
            <nav
              aria-label="Settings Sections"
              class="flex min-h-0 w-60 flex-none flex-col pane px-3 pb-3"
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
          <For each={visible()}>
            {(s) => (
              <Show when={seen(s.id)}>
                <div
                  ref={(el) => bodies.set(s.id, el)}
                  class={[
                    "min-h-0 flex-1 flex-col pane pt-4 pb-(--safe-bottom) md:pt-0",
                    current()?.id === s.id ? "flex" : "hidden",
                  ]}
                >
                  <Page width="reading" class="flex flex-1 flex-col">
                    {/* Plays again each time its section shows. */}
                    <div class="flex flex-1 animate-view-enter flex-col space-y-6">
                      <h2 class="hidden px-4 text-lg font-medium md:block">{s.title}</h2>
                      <Loading fallback={<LoadingState label={`Loading ${s.title}`} />}>
                        <Guard what={s.title}>
                          <Dynamic component={s.view} />
                        </Guard>
                      </Loading>
                    </div>
                  </Page>
                </div>
              </Show>
            )}
          </For>
        </Loading>
      </Guard>
    </Layer>
  );
}
