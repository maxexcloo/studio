import { useNavigate } from "@solidjs/router";
import { Keyboard, Layers, LogOut, Settings, Smartphone } from "lucide";
import { Loading } from "solid-js";

import { desktop, standalone } from "../../lib/viewport";
import { isAdmin, signOut, useDeployment, useMe } from "../../queries/settings";
import { useSaveTheme } from "../../theme/account";
import { MODES, theme } from "../../theme/presets";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { preloadSettings } from "./preload";
import { openInstall, openShortcuts } from "./sheets";

/** The avatar's menu: colour scheme, then Library and Settings, shortcuts or install, and sign-out. */
export function AccountMenu(props: { class: string }) {
  const navigate = useNavigate();
  const me = useMe();
  const saveTheme = useSaveTheme();
  const deployment = useDeployment();
  const items = (): MenuItem[] => [
    ...MODES.map((m, i) => ({
      label: m.label,
      icon: <Icon of={m.icon} />,
      section: i === 0 ? "Colour Scheme" : undefined,
      checked: theme.mode === m.value,
      onSelect: () => saveTheme({ mode: m.value }),
    })),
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
    ...[
      ...(desktop()
        ? [
            {
              label: "Keyboard Shortcuts",
              icon: <Icon of={Keyboard} />,
              hint: "?",
              onSelect: openShortcuts,
            },
          ]
        : standalone
          ? []
          : [{ label: "Install Studio", icon: <Icon of={Smartphone} />, onSelect: openInstall }]),
      // Read without waiting, so the header never holds up the first screen.
      ...(!deployment.isSuccess || deployment.data.singleUser
        ? []
        : [{ label: "Sign Out", icon: <Icon of={LogOut} />, onSelect: () => void signOut() }]),
    ].map((item, i) => ({ ...item, divider: i === 0 })),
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
          <span class="grid size-8.5 place-items-center rounded-full bg-default text-sm leading-none font-bold text-foreground uppercase ring-[1.5px] ring-brand/85 ring-inset font-stretch-[118%]">
            <Loading fallback="">{me.data?.name.slice(0, 1)}</Loading>
          </span>
        </Button>
      )}
      items={items()}
    />
  );
}
