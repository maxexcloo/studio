// The four spaces in a native pager (react-native-pager-view) under one shared navigation bar: a
// segmented control in the centre switches them, Chats leads and Library and Settings trail as
// pushed pages. The open space adds its search and one menu; selecting adds a bottom toolbar. Over
// Dream's always-dark stage the bar and status bar turn dark.
import { Host, Image, Picker } from "@expo/ui/swift-ui";
import { accessibilityLabel, pickerStyle, tag, tint } from "@expo/ui/swift-ui/modifiers";
import { router, Stack } from "expo-router";
import { useTabsWithTriggers } from "expo-router/ui";
import { StatusBar } from "expo-status-bar";
import { useEffect, useRef } from "react";
import { View } from "react-native";
import PagerView from "react-native-pager-view";

import { colours } from "@/theme";

import { useBar } from "./bars";
import { useTints } from "./Button";
import { tap } from "./feedback";
import { symbols } from "./icons";
import { ToolbarItems } from "./ToolbarItems";
import type { Action, Space, SpacesProps, ToolbarProps } from "./types";
import { useSpaces } from "./useSpaces";

const go = (name: string) => router.navigate(`/${name}`);

/** The open space's choices, filters and actions in one menu, destructive last. */
function menuActions(bar: ToolbarProps): Action[] {
  const choices: Action[] =
    bar.segmented?.options.map((option) => ({
      icon: option.icon,
      key: `segment-${option.value}`,
      onPress: () => bar.segmented?.onChange(option.value),
      selected: bar.segmented?.value === option.value,
      title: option.label,
    })) ?? [];
  return [...(bar.actions ?? []), ...choices, ...(bar.filter?.actions ?? [])];
}

/** "Dream, 3 new" for VoiceOver; the native segmented control has no badges of its own. */
const badgeLabel = (label: string, badge: Space["badge"]) =>
  badge === undefined || badge === 0
    ? label
    : badge === "dot"
      ? `${label}, new`
      : `${label}, ${badge} new`;

/** A pushed space in the bar: its symbol, tinted by its tone, with the system's badge. */
function SpaceButton({ space }: { space: Space }) {
  const badge = space.badge === "dot" ? " " : space.badge ? String(space.badge) : undefined;
  return (
    <Stack.Toolbar.Button
      accessibilityLabel={badgeLabel(space.title, space.badge)}
      onPress={() => router.push(`/${space.name}`)}
      {...(space.tone ? { tintColor: colours[space.tone] } : {})}
    >
      <Stack.Toolbar.Icon sf={symbols[space.icon]} />
      {badge !== undefined && <Stack.Toolbar.Badge>{badge}</Stack.Toolbar.Badge>}
    </Stack.Toolbar.Button>
  );
}

function Switcher({ focused, main }: { focused?: string; main: Space[] }) {
  // VoiceOver reads each symbol segment by its space's name.
  const tints = useTints();
  return (
    <Host matchContents>
      <Picker
        modifiers={[pickerStyle("segmented"), tint(tints.accent)]}
        onSelectionChange={(name: string) => go(name)}
        selection={focused ?? ""}
      >
        {main.map((space) => (
          <Image
            key={space.name}
            modifiers={[tag(space.name), accessibilityLabel(badgeLabel(space.title, space.badge))]}
            systemName={symbols[space.icon]}
          />
        ))}
      </Picker>
    </Host>
  );
}

export function Spaces({ spaces: all }: SpacesProps) {
  const { lead, main: spaces, trail } = useSpaces(all);
  const { descriptors, NavigationContent, state } = useTabsWithTriggers({
    triggers: spaces.map((space) => ({
      href: `/${space.name}`,
      name: space.name,
      type: "internal",
    })),
  });
  const focused = state.routes[state.index]?.name;
  const index = Math.max(
    0,
    spaces.findIndex((space) => space.name === focused),
  );
  const pager = useRef<PagerView>(null);
  const shown = useRef(index);
  useEffect(() => {
    if (shown.current === index) return;
    shown.current = index;
    tap();
    pager.current?.setPage(index);
  }, [index]);

  const bar = useBar(focused);
  const actions = bar ? menuActions(bar) : [];
  const dream = focused === "dream";
  const screen = (name: string) => {
    const route = state.routes.find((each) => each.name === name);
    return route && descriptors[route.key]?.render();
  };

  // The bar belongs to the root stack's screen for the spaces, so it sits outside the navigator.
  return (
    <>
      <Stack.Screen
        options={{
          headerSearchBarOptions: bar?.search && {
            hideWhenScrolling: false,
            onChangeText: (event) => bar.search?.onChange(event.nativeEvent.text),
            placeholder: bar.search.placeholder,
            placement: "integratedButton",
          },
          headerShown: true,
          headerBlurEffect: dream ? "systemChromeMaterialDark" : undefined,
          headerTintColor: dream ? "white" : undefined,
          headerTitle: () => <Switcher focused={focused} main={spaces} />,
          title: spaces[index]?.title ?? "",
        }}
      />
      <StatusBar style={dream ? "light" : "auto"} />
      <Stack.Toolbar placement="left">
        {lead.map((space) => (
          <SpaceButton key={space.name} space={space} />
        ))}
      </Stack.Toolbar>
      <Stack.Toolbar placement="right">
        {bar?.selection ? (
          <Stack.Toolbar.Button onPress={bar.selection.onCancel} variant="done">
            Cancel
          </Stack.Toolbar.Button>
        ) : actions.length === 1 && !bar?.filter && !bar?.menus?.length ? (
          <Stack.Toolbar.Button
            accessibilityLabel={actions[0]!.title}
            icon={symbols[actions[0]!.icon ?? "more"]}
            onPress={actions[0]!.onPress}
          />
        ) : (
          (actions.length > 0 || !!bar?.menus?.length) && (
            <Stack.Toolbar.Menu
              accessibilityLabel={bar?.filter?.label ?? "Options"}
              icon={symbols[bar?.filter?.icon ?? "more"]}
            >
              {bar?.menus?.map((menu) => (
                <Stack.Toolbar.Menu key={menu.label} inline title={menu.label}>
                  <ToolbarItems actions={menu.actions} />
                </Stack.Toolbar.Menu>
              ))}
              <ToolbarItems actions={actions} />
            </Stack.Toolbar.Menu>
          )
        )}
        {trail.map((space) => (
          <SpaceButton key={space.name} space={space} />
        ))}
      </Stack.Toolbar>
      {bar?.selection && (
        <Stack.Toolbar placement="bottom">
          <Stack.Toolbar.Spacer />
          <Stack.Toolbar.Button disabled>{`${bar.selection.count} Selected`}</Stack.Toolbar.Button>
          <Stack.Toolbar.Spacer />
          {/* A menu stays open with nothing selected, so Select All works; its items decide. */}
          {bar.selection.actions.map((action) =>
            action.menu ? (
              <Stack.Toolbar.Menu
                key={action.key}
                accessibilityLabel={action.title}
                disabled={action.disabled}
                icon={symbols[action.icon ?? "more"]}
              >
                <ToolbarItems actions={action.menu} />
              </Stack.Toolbar.Menu>
            ) : (
              <Stack.Toolbar.Button
                key={action.key}
                accessibilityLabel={action.title}
                disabled={action.disabled ?? bar.selection?.count === 0}
                icon={action.icon && symbols[action.icon]}
                onPress={action.onPress}
                tintColor={action.destructive ? colours.danger : undefined}
              />
            ),
          )}
        </Stack.Toolbar>
      )}
      <NavigationContent>
        <PagerView
          ref={pager}
          initialPage={index}
          onPageSelected={(event) => {
            const space = spaces[event.nativeEvent.position];
            shown.current = event.nativeEvent.position;
            if (space && space.name !== focused) {
              tap();
              go(space.name);
            }
          }}
          style={{ flex: 1 }}
        >
          {spaces.map((space) => (
            <View key={space.name} collapsable={false} style={{ flex: 1 }}>
              {screen(space.name)}
            </View>
          ))}
        </PagerView>
      </NavigationContent>
    </>
  );
}
