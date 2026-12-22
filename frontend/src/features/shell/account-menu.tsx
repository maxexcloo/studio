import { useNavigate } from "@solidjs/router";
import {
  type IconNode,
  Keyboard,
  Layers,
  LogOut,
  Palette,
  Settings,
  Smartphone,
  SunMoon,
} from "lucide";
import { Loading } from "solid-js";

import { desktop, standalone, touchOnly } from "../../lib/viewport";
import { isAdmin, signOut, useDeployment, useMe } from "../../queries/settings";
import { useSaveTheme } from "../../theme/account";
import { MODES, PRESETS, theme } from "../../theme/presets";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { preloadSettings } from "./preload";
import { openInstall, openShortcuts } from "./sheets";

/** The avatar's menu: colour scheme and theme, Library and Settings, shortcuts or install, then Sign Out alone. */
export function AccountMenu(props: { class: string }) {
  const navigate = useNavigate();
  const me = useMe();
  const saveTheme = useSaveTheme();
  const deployment = useDeployment();
  const modes = (): MenuItem[] =>
    MODES.map((m) => ({
      label: m.label,
      icon: <Icon of={m.icon} />,
      checked: theme.mode === m.value,
      // Stays open, so several can be tried in turn.
      keepOpen: true,
      onSelect: () => saveTheme({ mode: m.value }),
    }));
  const presets = (): MenuItem[] =>
    PRESETS.map((p) => ({
      label: p.label,
      icon: (
        <span
          class="icon shrink-0 rounded-full border border-border"
          style={{ background: p.swatch }}
        />
      ),
      checked: theme.preset === p.value,
      keepOpen: true,
      onSelect: () => saveTheme({ preset: p.value }),
    }));
  // Each opens as a submenu, its row naming the current choice, so the menu stays short.
  const choices = (label: string, icon: IconNode, rows: MenuItem[]): MenuItem => ({
    label,
    icon: <Icon of={icon} />,
    hint: rows.find((r) => r.checked)?.label,
    items: rows,
  });
  const items = (): MenuItem[] => [
    choices("Colour Scheme", SunMoon, modes()),
    choices("Theme", Palette, presets()),
    {
      label: "Library",
      icon: <Icon of={Layers} />,
      divider: true,
      onSelect: () => navigate("/library"),
    },
    {
      label: "Settings",
      icon: <Icon of={Settings} />,
      onSelect: () => navigate("/settings"),
    },
    ...(desktop() && !touchOnly
      ? [
          {
            label: "Keyboard Shortcuts…",
            icon: <Icon of={Keyboard} />,
            hint: "?",
            divider: true,
            onSelect: openShortcuts,
          },
        ]
      : standalone
        ? []
        : [
            {
              label: "Install Studio…",
              icon: <Icon of={Smartphone} />,
              divider: true,
              onSelect: openInstall,
            },
          ]),
    // Read without waiting, so the header never holds up the first screen.
    ...(!deployment.isSuccess || deployment.data.singleUser
      ? []
      : [
          {
            label: "Sign Out",
            icon: <Icon of={LogOut} />,
            divider: true,
            danger: true,
            onSelect: () => void signOut(),
          },
        ]),
  ];
  return (
    <Menu
      label="Account"
      header={
        <Loading fallback={null}>
          <p class="truncate text-sm font-semibold">{me.data?.name}</p>
          <p class="text-xs text-muted">{isAdmin(me) ? "Administrator" : me.data?.groupName}</p>
        </Loading>
      }
      trigger={(t) => (
        <Button
          {...t}
          variant="ghost"
          label="Account"
          class={props.class}
          onPointerEnter={preloadSettings}
          onFocus={preloadSettings}
        >
          <span class="grid size-8.5 place-items-center rounded-full bg-default text-sm leading-none font-bold text-foreground uppercase font-stretch-[118%]">
            <Loading fallback="">{me.data?.name.slice(0, 1)}</Loading>
          </span>
        </Button>
      )}
      items={items()}
    />
  );
}
