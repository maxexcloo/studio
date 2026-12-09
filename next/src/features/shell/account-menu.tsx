import { DropdownMenu } from "@kobalte/core/dropdown-menu";
import { useNavigate } from "@solidjs/router";
import { Check, Keyboard, Layers, LogOut, Settings, Smartphone, Users } from "lucide";
import { For, Loading, Show } from "solid-js";

import { desktop } from "../../lib/viewport";
import { useMe } from "../../queries/settings";
import { PRESETS, saveTheme, theme, type Theme } from "../../theme/presets";
import { Icon } from "../../ui/icon";
import { openInstall } from "./install";
import { openShortcuts } from "./shortcuts-sheet";

const MODES: { value: Theme["mode"]; label: string }[] = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "System" },
];
const Tick = () => (
  <DropdownMenu.ItemIndicator class="ml-auto">
    <Icon of={Check} />
  </DropdownMenu.ItemIndicator>
);
const standalone = matchMedia("(display-mode: standalone)").matches;

/** The avatar's menu: Library, People, Settings, appearance, shortcuts, install and sign-out. */
export function AccountMenu() {
  const navigate = useNavigate();
  const me = useMe();
  const item = "menu-item menu-item--default [&_svg]:size-4";
  const label = "px-2 pt-2 pb-1 text-xs text-muted";
  return (
    <DropdownMenu placement="bottom-end" gutter={6}>
      <DropdownMenu.Trigger
        aria-label="Account"
        title="Account"
        class="button button--ghost button--md button--icon-only"
      >
        <span class="avatar avatar--sm">
          <span class="avatar__fallback bg-foreground! text-background!">
            <Loading fallback="">{me.data?.name.slice(0, 1)}</Loading>
          </span>
        </span>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content class="dropdown__popover popover z-[70] w-60">
          <div class="menu p-1">
            <Loading fallback={null}>
              <div class="px-2 pt-2 pb-1.5">
                <p class="truncate text-sm font-semibold">{me.data?.name}</p>
                <p class="text-xs text-muted">
                  {me.data?.groupName} · {me.data?.role === "administrator" ? "Admin" : "Member"}
                </p>
              </div>
            </Loading>
            <DropdownMenu.Separator class="my-1 border-separator" />
            <DropdownMenu.Item class={item} onSelect={() => navigate("/library")}>
              <Icon of={Layers} />
              Library
            </DropdownMenu.Item>
            <DropdownMenu.Item class={item} onSelect={() => navigate("/library/people")}>
              <Icon of={Users} />
              People
            </DropdownMenu.Item>
            <DropdownMenu.Item class={item} onSelect={() => navigate("/settings")}>
              <Icon of={Settings} />
              Settings
            </DropdownMenu.Item>
            <DropdownMenu.Separator class="my-1 border-separator" />
            <DropdownMenu.RadioGroup
              value={theme.mode}
              onChange={(mode) => saveTheme({ mode: mode as Theme["mode"] })}
            >
              <DropdownMenu.GroupLabel class={label}>Theme</DropdownMenu.GroupLabel>
              <For each={MODES}>
                {(m) => (
                  <DropdownMenu.RadioItem value={m.value} closeOnSelect={false} class={item}>
                    {m.label}
                    <Tick />
                  </DropdownMenu.RadioItem>
                )}
              </For>
            </DropdownMenu.RadioGroup>
            <DropdownMenu.RadioGroup
              value={theme.preset}
              onChange={(preset) => saveTheme({ preset })}
            >
              <DropdownMenu.GroupLabel class={label}>Preset</DropdownMenu.GroupLabel>
              <For each={PRESETS}>
                {(p) => (
                  <DropdownMenu.RadioItem value={p.value} closeOnSelect={false} class={item}>
                    <span
                      class="size-4 rounded-full border border-border"
                      style={{ background: p.swatch }}
                    />
                    {p.label}
                    <Tick />
                  </DropdownMenu.RadioItem>
                )}
              </For>
            </DropdownMenu.RadioGroup>
            <DropdownMenu.Separator class="my-1 border-separator" />
            <Show
              when={desktop()}
              fallback={
                <Show when={!standalone}>
                  <DropdownMenu.Item class={item} onSelect={openInstall}>
                    <Icon of={Smartphone} />
                    Install Studio
                  </DropdownMenu.Item>
                </Show>
              }
            >
              <DropdownMenu.Item class={item} onSelect={openShortcuts}>
                <Icon of={Keyboard} />
                Keyboard Shortcuts<span class="ml-auto text-xs text-muted">?</span>
              </DropdownMenu.Item>
            </Show>
            <DropdownMenu.Item class={item} onSelect={() => navigate("/sign-in?signed-out=1")}>
              <Icon of={LogOut} />
              Sign Out
            </DropdownMenu.Item>
          </div>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu>
  );
}
