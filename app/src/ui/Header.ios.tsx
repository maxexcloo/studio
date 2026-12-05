// The real UINavigationBar for pushed pages: system back, a large collapsing title, the system
// search field, a trailing button and a UIMenu.
import { type NativeStackNavigationOptions, Stack } from "expo-router";

import { symbols } from "./icons";
import { splitActions } from "./splitActions";
import type { HeaderProps } from "./types";

/** A transparent bar, so iOS 26 draws Liquid Glass over the content. */
export const stackOptions: NativeStackNavigationOptions = {
  headerBackButtonDisplayMode: "minimal",
  headerLargeTitleShadowVisible: false,
  headerShown: false,
  headerTransparent: true,
};

export function Header({ action, large, menu, search, title }: HeaderProps) {
  return (
    <>
      <Stack.Screen
        options={{
          headerLargeTitleEnabled: large,
          headerSearchBarOptions: search && {
            hideWhenScrolling: false,
            onChangeText: (event) => search.onChange(event.nativeEvent.text),
            placeholder: search.placeholder,
          },
          headerShown: true,
          title,
        }}
      />
      {(action || menu) && (
        <Stack.Toolbar placement="right">
          {action && (
            <Stack.Toolbar.Button
              accessibilityLabel={action.title}
              icon={symbols[action.icon ?? "more"]}
              onPress={action.onPress}
            />
          )}
          {menu && (
            <Stack.Toolbar.Menu accessibilityLabel={menu.label} icon={symbols[menu.icon ?? "more"]}>
              {[...splitActions(menu.actions).safe, ...splitActions(menu.actions).risky].map(
                (each) => (
                  <Stack.Toolbar.MenuAction
                    key={each.key}
                    destructive={each.destructive}
                    icon={each.icon && symbols[each.icon]}
                    isOn={each.selected}
                    onPress={each.onPress}
                  >
                    {each.title}
                  </Stack.Toolbar.MenuAction>
                ),
              )}
            </Stack.Toolbar.Menu>
          )}
        </Stack.Toolbar>
      )}
    </>
  );
}
