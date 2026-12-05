import {
  DarkTheme,
  DefaultTheme,
  type ErrorBoundaryProps,
  Stack,
  ThemeProvider,
} from "expo-router";
import { StatusBar } from "expo-status-bar";
import { useColorScheme, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { StudioProvider } from "studio-web";

import { SignedIn } from "@/components/SignedIn";
import { reloadForChunk, useDevice } from "@/data/device";
import { queryClient, sync } from "@/studio";
import { colours } from "@/theme";
import { Empty } from "@/ui/Empty";
import { stackOptions } from "@/ui/Header";
import { Root } from "@/ui/Root";
import { viewerOptions } from "@/ui/viewerOptions";

export const unstable_settings = { initialRouteName: "(spaces)" };

export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  if (reloadForChunk(error)) return null;
  return (
    <View style={{ backgroundColor: colours.background, flex: 1, justifyContent: "center" }}>
      <Empty
        action={{ key: "retry", onPress: () => void retry(), title: "Retry" }}
        failed
        title={error.message}
      />
    </View>
  );
}

export default function Layout() {
  useDevice();
  const base = useColorScheme() === "dark" ? DarkTheme : DefaultTheme;
  const theme = {
    ...base,
    colors: { ...base.colors, background: colours.background, primary: colours.accent },
  } as typeof base;
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <StudioProvider client={queryClient} sync={sync}>
        <ThemeProvider value={theme}>
          <Root>
            <StatusBar style="auto" />
            <SignedIn>
              <Stack screenOptions={stackOptions}>
                <Stack.Screen name="viewer/[id]" options={viewerOptions} />
              </Stack>
            </SignedIn>
          </Root>
        </ThemeProvider>
      </StudioProvider>
    </GestureHandlerRootView>
  );
}
