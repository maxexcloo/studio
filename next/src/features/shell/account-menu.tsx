import { useNavigate } from "@solidjs/router";
import { Keyboard, Layers, LogOut, Settings, Smartphone, Users } from "lucide";
import { Loading } from "solid-js";

import { desktop } from "../../lib/viewport";
import { isAdmin, signOut, useMe } from "../../queries/settings";
import { useSaveTheme } from "../../theme/account";
import { MODES, PRESETS, theme } from "../../theme/presets";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { openInstall } from "./install";
import { openShortcuts } from "./shortcuts-sheet";

const standalone = matchMedia("(display-mode: standalone)").matches;

/** The avatar's menu: appearance, then Library, People, Settings, shortcuts, install and sign-out. */
export function AccountMenu() {
  const navigate = useNavigate();
  const me = useMe();
  const saveTheme = useSaveTheme();
  const items = (): MenuItem[] => [
    ...MODES.map((m, i) => ({
      label: m.label,
      section: i === 0 ? "Colour Scheme" : undefined,
      checked: theme.mode === m.value,
      onSelect: () => saveTheme({ mode: m.value }),
    })),
    ...PRESETS.map((p, i) => ({
      label: p.label,
      section: i === 0 ? "Preset" : undefined,
      icon: (
        <span class="size-4 rounded-full border border-border" style={{ background: p.swatch }} />
      ),
      checked: theme.preset === p.value,
      onSelect: () => saveTheme({ preset: p.value }),
    })),
    {
      label: "Library",
      icon: <Icon of={Layers} />,
      divider: true,
      onSelect: () => navigate("/library"),
    },
    { label: "People", icon: <Icon of={Users} />, onSelect: () => navigate("/library/people") },
    { label: "Settings", icon: <Icon of={Settings} />, onSelect: () => navigate("/settings") },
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
      { label: "Sign Out", icon: <Icon of={LogOut} />, onSelect: () => void signOut() },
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
        <Button {...t} variant="ghost" label="Account">
          <span class="avatar avatar--sm">
            <span class="avatar__fallback bg-foreground! text-background!">
              <Loading fallback="">{me.data?.name.slice(0, 1)}</Loading>
            </span>
          </span>
        </Button>
      )}
      items={items()}
    />
  );
}
