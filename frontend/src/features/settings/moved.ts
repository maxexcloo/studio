import { useLocation, useNavigate } from "@solidjs/router";
import { createEffect } from "solid-js";

/** Where an address that has gone now leads, for links made before it moved. */
export const MOVED: Record<string, string> = {
  "/administration/accounts": "/administration/users",
  "/administration/assistant": "/administration/models",
  "/administration/studio-models": "/administration/models",
  "/library": "/administration",
  "/library/discards": "/dream-settings/discards",
  "/library/files": "/administration/files",
  "/library/loras": "/administration/loras",
  "/library/models": "/administration/models",
  "/library/projects": "/dream-settings/projects",
  "/library/suggestions": "/dream-settings/suggestions",
  "/library/taste": "/dream-settings/taste",
  "/library/templates": "/administration/templates",
  "/settings/about": "/administration/about",
  "/settings/accounts": "/administration/users",
  "/settings/admin": "/administration",
  "/settings/browse": "/administration/plugins",
  "/settings/civitai": "/settings/connections",
  "/settings/configuration": "/administration/plugins",
  "/settings/defaults": "/settings/models",
  "/settings/discards": "/dream-settings/discards",
  "/settings/dream": "/dream-settings/settings",
  "/settings/metadata": "/administration/upkeep",
  "/settings/performance": "/administration/performance",
  "/settings/plugins": "/administration/plugins",
  "/settings/prompt-rules": "/dream-settings/taste",
  "/settings/projects": "/dream-settings/projects",
  "/settings/studio-defaults": "/administration/models",
  "/settings/studio-models": "/administration/models",
  "/settings/suggestions": "/dream-settings/suggestions",
  "/settings/taste": "/dream-settings/taste",
  "/settings/upkeep": "/administration/upkeep",
  "/settings/usage": "/administration/usage",
  "/settings/workers": "/administration/workers",
};

/** Sends an address that has gone to where it now leads, keeping its query. */
export function useMoved() {
  const location = useLocation();
  const navigate = useNavigate();
  createEffect(
    () => MOVED[location.pathname.replace(/\/$/, "")],
    (to) => void (to && navigate(to + location.search, { replace: true })),
  );
}
