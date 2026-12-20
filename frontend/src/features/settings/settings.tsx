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
import { Select } from "../../ui/select";
import { page } from "../shell/pages";
import { ADMIN_SECTIONS, type Section, SECTIONS } from "./sections";

const [last, saveLast] = persisted("settings", { section: "account", admin: "workers" });

/** Settings: a modal with section navigation on desktop; on phones a list of sections, each its own page. */
export default function Settings() {
  let list: HTMLElement | undefined,
    body: HTMLDivElement | undefined,
    tablist: HTMLDivElement | undefined;
  const params = useParams<{ section?: string }>();
  const navigate = useNavigate();
  const me = useMe();
  const deployment = useDeployment();
  const isAdmin = () => me.data?.role === "administrator";
  const visible = () =>
    SECTIONS.filter(
      (s) =>
        (!s.admin || isAdmin()) &&
        (!s.plugin || hasPlugin(me, s.plugin)) &&
        (!s.keyboard || !touchOnly),
    );
  const adminSections = () =>
    isAdmin()
      ? ADMIN_SECTIONS.filter(
          (s) =>
            (!s.accounts || !deployment.data?.singleUser) && (!s.plugin || hasPlugin(me, s.plugin)),
        )
      : [];
  const adminMatch = () => adminSections().find((s) => s.id === params.section);
  const inAdmin = () =>
    isAdmin() &&
    (params.section === "admin" ||
      !!adminMatch() ||
      (desktop() && !params.section && last.section === "admin"));
  const adminTab = () =>
    adminMatch() ?? adminSections().find((s) => s.id === last.admin) ?? adminSections()[0];
  const current = () => {
    if (inAdmin()) return visible().find((s) => s.id === "admin");
    return (
      visible().find((s) => s.id === params.section) ??
      (desktop() ? (visible().find((s) => s.id === last.section) ?? visible()[0]) : undefined)
    );
  };
  const open = (id: string) => {
    saveLast({ section: id });
    navigate(`/settings/${id}`, { replace: desktop() });
  };
  const openAdminTab = (id: string) => {
    saveLast({ section: "admin", admin: id });
    navigate(`/settings/${id}`, { replace: true });
  };
  const active = () => (current()?.id === "admin" ? adminTab() : current());
  const named = () => {
    if (desktop()) return undefined;
    if (inAdmin()) return adminTab();
    return visible().find((s) => s.id === params.section);
  };
  const onTabKey = (e: KeyboardEvent) => {
    const tabs = adminSections();
    if (tabs.length < 2) return;
    const at = tabs.findIndex((a) => a.id === active()?.id);
    if (at < 0) return;
    const next =
      e.key === "ArrowRight"
        ? (at + 1) % tabs.length
        : e.key === "ArrowLeft"
          ? (at - 1 + tabs.length) % tabs.length
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? tabs.length - 1
              : -1;
    if (next < 0) return;
    e.preventDefault();
    const id = tabs[next]!.id;
    openAdminTab(id);
    queueMicrotask(() => tablist?.querySelector<HTMLElement>(`[data-tab="${id}"]`)?.focus());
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
      title={named()?.title ?? "Settings"}
      onClose={() => navigate(`/${page()}`)}
      onBack={named() ? () => navigate("/settings") : undefined}
      scroller={() => [list, body].find((el) => el?.isConnected)}
      place={() => active()?.id ?? ""}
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
              <div class="space-y-0.5">
                <h3 class="px-3 pb-1 text-xs font-medium">You</h3>
                <For each={visible().filter((s) => s.group === "You")}>{item}</For>
              </div>
              <div class="mt-4 space-y-0.5 md:mt-2 md:border-t md:border-separator md:pt-2">
                <For each={visible().filter((s) => !s.group)}>{item}</For>
              </div>
            </nav>
          </Show>
          <Show when={active()}>
            <div
              ref={body}
              class="flex min-h-0 flex-1 flex-col pane pt-4 pb-(--safe-bottom) md:pt-0"
            >
              <Page width="reading" class="flex flex-1 flex-col space-y-6">
                <Show when={current()?.id === "admin" && adminSections().length > 1}>
                  <Show
                    when={desktop()}
                    fallback={
                      <div class="px-4">
                        <Select
                          label="Admin Section"
                          value={active()!.id}
                          options={adminSections().map((a) => ({ value: a.id, label: a.title }))}
                          onChange={openAdminTab}
                        />
                      </div>
                    }
                  >
                    <div
                      ref={tablist}
                      role="tablist"
                      aria-label="Admin Sections"
                      onKeyDown={onTabKey}
                      class="flex flex-wrap gap-1 px-4"
                    >
                      <For each={adminSections()} keyed={(a) => a.id}>
                        {(a) => {
                          const selected = () => active()?.id === a().id;
                          return (
                            <button
                              type="button"
                              role="tab"
                              data-tab={a().id}
                              tabindex={selected() ? 0 : -1}
                              aria-selected={selected() ? "true" : "false"}
                              onClick={() => openAdminTab(a().id)}
                              class={[
                                "inline-flex h-8 shrink-0 items-center rounded-field px-3 text-sm font-medium whitespace-nowrap transition-colors pointer-coarse:min-h-11 focus-visible:status-focused",
                                selected()
                                  ? "bg-default text-foreground"
                                  : "text-muted hover:bg-default/60 hover:text-foreground",
                              ]}
                            >
                              {a().title}
                            </button>
                          );
                        }}
                      </For>
                    </div>
                  </Show>
                </Show>
                <Show when={active()} keyed>
                  {(s) => (
                    <>
                      <h2 class="hidden px-4 text-lg font-medium md:block">{s.title}</h2>
                      <Loading fallback={<LoadingState label={`Loading ${s.title}`} />}>
                        <Guard what={s.title}>
                          <Show when={s.view}>{(View) => <Dynamic component={View()} />}</Show>
                        </Guard>
                      </Loading>
                    </>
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
