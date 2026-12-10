import { useNavigate, useParams } from "@solidjs/router";
import { Dynamic } from "@solidjs/web";
import { ChevronRight } from "lucide";
import { For, Loading, Show } from "solid-js";

import { desktop } from "../../lib/viewport";
import { useMe } from "../../queries/settings";
import { LoadingState } from "../../ui/empty";
import { Guard } from "../../ui/guard";
import { Icon } from "../../ui/icon";
import { Layer, NavItem } from "../../ui/layer";
import { page } from "../shell/pages";
import { SECTIONS } from "./sections";

/** Settings: a modal with section navigation on desktop; on phones a list of sections, each its own page. */
export default function Settings() {
  const params = useParams<{ section?: string }>();
  const navigate = useNavigate();
  const me = useMe();
  const visible = () =>
    SECTIONS.filter(
      (s) =>
        (!s.admin || me.data?.role === "administrator") &&
        (!s.plugin || me.data?.enabledPlugins?.includes(s.plugin)),
    );
  const current = () =>
    visible().find((s) => s.id === params.section) ?? (desktop() ? visible()[0] : undefined);
  const open = (id: string) => navigate(`/settings/${id}`, { replace: desktop() });
  const named = () => (desktop() ? undefined : SECTIONS.find((s) => s.id === params.section));
  return (
    <Layer
      label="Settings"
      title={named()?.title ?? "Settings"}
      onClose={() => navigate(`/${page()}`)}
      onBack={named() ? () => navigate("/settings") : undefined}
    >
      <Guard what="Settings" class="flex-1 justify-center">
        <Loading
          fallback={
            <div class="flex-1">
              <LoadingState label="Loading Settings" />
            </div>
          }
        >
          <Show when={desktop() || !current()}>
            <nav
              aria-label="Settings Sections"
              class="min-h-0 flex-1 space-y-4 overflow-y-auto px-3 pt-3 pb-[max(1.5rem,env(safe-area-inset-bottom))] md:w-60 md:flex-none md:pt-0"
            >
              <For each={["You", "Studio", ""] as const}>
                {(group) => (
                  <Show when={visible().some((s) => s.group === group)}>
                    <div class="space-y-0.5">
                      <Show when={group}>
                        <h3 class="px-3 pb-1 text-xs text-muted">{group}</h3>
                      </Show>
                      <For each={visible().filter((s) => s.group === group)}>
                        {(s) => (
                          <NavItem
                            label={s.title}
                            icon={<Icon of={s.icon} />}
                            current={current()?.id === s.id}
                            onClick={() => open(s.id)}
                            hint={desktop() ? undefined : <Icon of={ChevronRight} />}
                          />
                        )}
                      </For>
                    </div>
                  </Show>
                )}
              </For>
            </nav>
          </Show>
          <Show when={current()} keyed>
            {(s) => (
              <div class="min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-4 pt-4 pb-[max(2rem,env(safe-area-inset-bottom))] md:px-8 md:pt-0">
                <div class="mx-auto max-w-2xl space-y-6">
                  <h2 class="hidden text-lg font-medium md:block">{s.title}</h2>
                  <Loading fallback={<LoadingState label={`Loading ${s.title}`} />}>
                    <Guard what={s.title}>
                      <Dynamic component={s.view} />
                    </Guard>
                  </Loading>
                </div>
              </div>
            )}
          </Show>
        </Loading>
      </Guard>
    </Layer>
  );
}
