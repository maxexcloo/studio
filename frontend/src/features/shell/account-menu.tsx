import { useNavigate } from "@solidjs/router";
import { Keyboard, Layers, LogOut, Settings, Smartphone, Users } from "lucide";
import { Loading } from "solid-js";

import { desktop } from "../../lib/viewport";
import { isAdmin, signOut, useDeployment, useMe } from "../../queries/settings";
import { useSaveTheme } from "../../theme/account";
import { MODES, PRESETS, theme } from "../../theme/presets";
import { Icon } from "../../ui/icon";
import { Menu, type MenuItem } from "../../ui/menu";
import { useBrowseItems } from "../browse/entries";
import { openInstall } from "./install";
import { preloadSettings } from "./preload";
import { openShortcuts } from "./shortcuts-sheet";

const standalone = matchMedia("(display-mode: standalone)").matches;

/** The avatar's menu: appearance, then Library, People, Settings, the outside browsers, shortcuts, install and sign-out. */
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
    {
      label: "People",
      icon: <Icon of={Users} />,
      onSelect: () => navigate("/library/people"),
    },
    {
      label: "Settings",
      icon: <Icon of={Settings} />,
      onSelect: () => navigate("/settings"),
    },
    ...browse({ icons: true }),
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
        <button
          {...t}
          type="button"
          aria-label="Account"
          title="Account"
          class={props.class}
          onPointerEnter={preloadSettings}
          onFocus={preloadSettings}
        >
          {/* The initial in a ring drawn like the icons beside it. */}
          <span class="grid size-5 place-items-center rounded-full border-[1.5px] border-current text-[0.625rem] leading-none font-semibold">
            <Loading fallback="">{me.data?.name.slice(0, 1)}</Loading>
          </span>
        </button>
      )}
      items={items()}
    />
  );
}
