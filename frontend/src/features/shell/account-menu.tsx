import { useNavigate } from "@solidjs/router";
import { Flag, Keyboard, Layers, LogOut, Settings, Smartphone } from "lucide";
import { Loading } from "solid-js";

import { desktop, standalone, touchOnly } from "../../lib/viewport";
import { isAdmin, signOut, useDeployment, useMe } from "../../queries/settings";
import { useSaveTheme } from "../../theme/account";
import { MODES, PRESETS, theme } from "../../theme/presets";
import { Button } from "../../ui/button";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { useBrowseItems } from "../browse/entries";
import { preloadSettings } from "./preload";
import { openReportProblem } from "./problem-report";
import { openInstall, openShortcuts } from "./sheets";

/** The avatar's menu: colour scheme and theme, on phones the outside browsers (the narrowest have no room for the mark's menu), Library and Settings, shortcuts or install and Report Problem, then Sign Out alone. */
export function AccountMenu(props: { class: string }) {
  const navigate = useNavigate();
  const me = useMe();
  const saveTheme = useSaveTheme();
  const deployment = useDeployment();
  const browse = useBrowseItems();
  const items = (): MenuItem[] => [
    ...MODES.map((m, i) => ({
      label: m.label,
      icon: <Icon of={m.icon} />,
      section: i === 0 ? "Colour Scheme" : undefined,
      checked: theme.mode === m.value,
      // Stays open, so several can be tried in turn.
      keepOpen: true,
      onSelect: () => saveTheme({ mode: m.value }),
    })),
    ...PRESETS.map((p, i) => ({
      label: p.label,
      icon: (
        <span
          class="icon shrink-0 rounded-full border border-border"
          style={{ background: p.swatch }}
        />
      ),
      section: i === 0 ? "Theme" : undefined,
      checked: theme.preset === p.value,
      keepOpen: true,
      onSelect: () => saveTheme({ preset: p.value }),
    })),
    ...(desktop() ? [] : browse()),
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
      ...(desktop() && !touchOnly
        ? [
            {
              label: "Keyboard Shortcuts…",
              icon: <Icon of={Keyboard} />,
              hint: "?",
              onSelect: openShortcuts,
            },
          ]
        : standalone
          ? []
          : [{ label: "Install Studio…", icon: <Icon of={Smartphone} />, onSelect: openInstall }]),
      {
        label: "Report Problem…",
        icon: <Icon of={Flag} />,
        onSelect: openReportProblem,
      },
    ].map((item, i) => ({ ...item, divider: i === 0 })),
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
