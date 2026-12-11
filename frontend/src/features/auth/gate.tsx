import type { JSX } from "@solidjs/web";
import { Loading, Show } from "solid-js";

import { useMe, usePreferences } from "../../queries/settings";
import { useThemeSync } from "../../theme/account";
import { LoadingState } from "../../ui/empty";

/** The shell waits for the account and its saved look, so it first paints in the right theme; a failure reaches the app's error screen. */
export function AccountGate(props: { children: JSX.Element }) {
  const me = useMe();
  const preferences = usePreferences();
  return (
    <Loading
      fallback={
        <div class="flex h-dvh items-center justify-center">
          <LoadingState label="Loading Studio" />
        </div>
      }
    >
      <Show when={me.data && preferences.data}>
        <Synced />
        {props.children}
      </Show>
    </Loading>
  );
}

function Synced() {
  useThemeSync();
  return null;
}
