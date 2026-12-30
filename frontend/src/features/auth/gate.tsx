import type { JSX } from "@solidjs/web";
import { Loading, Show } from "solid-js";

import { useThemeSync } from "../../app/pages/theme-sync";
import { useMe, usePreferences } from "../../queries/account/settings";
import { LoadingState } from "../../ui/marks/empty";

/**
 * The shell waits only for the account; the page already painted this device's last theme, and the
 * account's saved one follows once its preferences load. A failure reaches the app's error screen.
 */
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
      <Show when={me.data}>
        <Show when={preferences.isSuccess}>
          <Synced />
        </Show>
        {props.children}
      </Show>
    </Loading>
  );
}

function Synced() {
  useThemeSync();
  return null;
}
