// Test fixture: runs a hook as the app does, under the provider of its query client.
import { QueryClientProvider } from "@tanstack/solid-query";
import { createComponent, createRenderEffect, flush } from "solid-js";

import { queryClient } from "./client";

// Mounted, it listens for focus and the connection on a window that tests only partly stand in for.
queryClient.mount = queryClient.unmount = () => {};

export function within<T>(use: () => T): T {
  let made!: { of: T };
  // An effect keeps what the hook sets up, which a memo nothing reads would let go.
  createRenderEffect(
    () => {
      const shown = createComponent(QueryClientProvider, {
        client: queryClient,
        get children() {
          made ??= { of: use() };
          return undefined;
        },
      });
      return typeof shown === "function" ? (shown as () => unknown)() : shown;
    },
    () => {},
  );
  flush();
  return made.of;
}
