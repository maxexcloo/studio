import { useNavigate } from "@solidjs/router";
import {
  Layers,
  LogOut,
  Palette,
  Settings,
  Smartphone,
  Sparkles,
  SunMoon,
  WandSparkles,
} from "lucide";
import { Loading } from "solid-js";

import { openInstall } from "../../app/pages/sheets";
import { useSaveTheme } from "../../app/pages/theme-sync";
import { desktop, standalone, touchOnly } from "../../lib/screen/viewport";
import { hasPlugin, isAdmin, signOut, useDeployment, useMe } from "../../queries/account/settings";
import { MODES, PRESETS, theme } from "../../theme/presets";
import { Button } from "../../ui/buttons/button";
import { Icon } from "../../ui/marks/icon";
import { Menu, type MenuItem } from "../../ui/menus/menu";
import { byLabel, choice, group } from "../../ui/menus/menu-items";
import { preloadSettings } from "./preload";

/** The avatar's menu: colour scheme and theme, then Dream and Settings, install where it helps, an administrator's Administration alone, then Sign Out alone; each group A–Z. */
export function AccountMenu(props: { class: string }) {
  const navigate = useNavigate();
  const me = useMe();
  const saveTheme = useSaveTheme();
  const deployment = useDeployment();
  const items = (): MenuItem[] => [
    choice(
      "Colour Scheme",
      <Icon of={SunMoon} />,
      MODES.map((m) => ({ ...m, icon: <Icon of={m.icon} /> })),
      theme.mode,
      (mode) => saveTheme({ mode }),
    ),
    choice(
      "Theme",
      <Icon of={Palette} />,
      PRESETS.map((p) => ({
        ...p,
        icon: (
          <span
            class="icon shrink-0 rounded-full border border-border"
            style={{ background: p.swatch }}
          />
        ),
      })),
      theme.preset,
      (preset) => saveTheme({ preset }),
    ),
    // Dream's records and Taste, or Taste alone with Dream off.
    ...group(
      byLabel([
        ...(hasPlugin(me, "dream") || hasPlugin(me, "taste")
          ? [
              {
                label: hasPlugin(me, "dream") ? "Dream" : "Taste",
                icon: <Icon of={hasPlugin(me, "dream") ? WandSparkles : Sparkles} />,
                onSelect: () => navigate("/dream-settings"),
              },
            ]
          : []),
        {
          label: "Settings",
          icon: <Icon of={Settings} />,
          onSelect: () => navigate("/settings"),
        },
      ]),
    ),
    ...(standalone || (desktop() && !touchOnly)
      ? []
      : [
          {
            label: "Install Studio…",
            icon: <Icon of={Smartphone} />,
            divider: true,
            onSelect: openInstall,
          },
        ]),
    ...(isAdmin(me)
      ? [
          {
            label: "Administration",
            icon: <Icon of={Layers} />,
            divider: true,
            onSelect: () => navigate("/administration"),
          },
        ]
      : []),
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
