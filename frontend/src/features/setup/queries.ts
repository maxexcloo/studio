// The setup steps' own changes: naming the account, where Radiance runs, a restart that is waited for,
// and being done.
import { useMutation } from "@tanstack/solid-query";

import { api } from "../../api/client";
import type { StudioResponse } from "../../api/types.gen";
import { keys } from "../../data/cache/queries";
import { queryClient } from "../../queries/client/client";

/** Restarts Studio and waits until it runs with every saved setting. */
async function restart() {
  await api.request("POST /api/admin/restart", {});
  const started = Date.now();
  // The old Studio answers until it stops, still listing what waits for the new one.
  while ((await api.request("GET /api/admin/settings"))?.some((s) => s.restart)) {
    if (Date.now() - started > 30_000)
      throw new Error("Studio hasn't restarted yet. Try again in a moment.");
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}
export const useApplySettings = () => useMutation(() => ({ mutationFn: restart }));

/** Tests a candidate Radiance address and optional API key variable before saving. */
export const useTestRadiance = () =>
  useMutation(() => ({
    meta: { inlineError: true },
    mutationFn: (body: { url: string; apiKeyEnv?: string }) =>
      api.request("POST /api/admin/radiance/test", { body }),
  }));

/** Saves where Radiance runs (and optionally its API key variable), restarting Studio when needed; a failure shows in the form. */
export const useConnectRadiance = () =>
  useMutation(() => ({
    meta: { inlineError: true },
    mutationFn: async ({ url, apiKeyEnv }: { url: string; apiKeyEnv?: string | null }) => {
      let needsRestart = false;
      if (apiKeyEnv !== undefined) {
        const envList = await api.request("PUT /api/admin/settings/{key}", {
          params: { key: "radiance.api-key-env" },
          body: { value: apiKeyEnv },
        });
        if (envList?.find((s) => s.key === "radiance.api-key-env")?.restart) needsRestart = true;
      }
      const list = await api.request("PUT /api/admin/settings/{key}", {
        params: { key: "radiance.url" },
        body: { value: url },
      });
      if (list?.find((s) => s.key === "radiance.url")?.restart) needsRestart = true;
      if (needsRestart) await restart();
      void queryClient.invalidateQueries();
      // A first read still waiting to try the old address again starts afresh.
      await queryClient.resetQueries({ queryKey: keys.models, exact: true });
    },
  }));

/** Keeps the setup steps from opening by themselves again. */
export const finishSetup = async () => {
  await api.request("POST /api/admin/setup");
  queryClient.setQueryData<StudioResponse<"GET /api/me">>(
    keys.me,
    (me) => me && { ...me, setup: false },
  );
};

/** Updates the signed-in account's display name without altering its sign-in identity. */
export const useRenameMe = () =>
  useMutation(() => ({
    meta: { inlineError: true },
    mutationFn: (name: string) => api.request("PATCH /api/me", { body: { name } }),
    onSuccess: (account) => {
      queryClient.setQueryData<StudioResponse<"GET /api/me">>(keys.me, (me) =>
        me ? { ...me, name: account.name } : me,
      );
    },
  }));
