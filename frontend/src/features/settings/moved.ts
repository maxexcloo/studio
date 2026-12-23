import { useLocation, useNavigate } from "@solidjs/router";
import { createEffect } from "solid-js";

/** Where an address that has gone now leads, for links made before it moved. */
export const MOVED: Record<string, string> = {
  "/library": "/administration",
  "/library/discards": "/settings/discards",
  "/library/files": "/administration/files",
  "/library/loras": "/administration/loras",
  "/library/models": "/administration/models",
  "/library/projects": "/settings/projects",
  "/library/suggestions": "/settings/suggestions",
  "/library/taste": "/settings/taste",
  "/library/templates": "/administration/templates",
  "/settings/accounts": "/administration/accounts",
  "/settings/admin": "/administration",
  "/settings/browse": "/administration/plugins",
  "/settings/configuration": "/administration/plugins",
  "/settings/defaults": "/settings/models",
  "/settings/metadata": "/administration/upkeep",
  "/settings/performance": "/administration/performance",
  "/settings/plugins": "/administration/plugins",
  "/settings/studio-defaults": "/administration/studio-models",
  "/settings/studio-models": "/administration/studio-models",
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

/** An address that has gone, on its way to where it now leads. */
export default function Moved() {
  useMoved();
  return null;
}
