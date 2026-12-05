import { createRoot } from "react-dom/client";

import { pageLifecycle } from "./platform/network.ts";
import { catalogue } from "./plugins/catalogue.ts";
import { loadRegistry } from "./plugins/registry.ts";
import { StudioProvider } from "./provider.tsx";
import { registerServiceWorker } from "./pwa/register.ts";
import { createQueryClient, startSync } from "./sync.ts";

// The server does not report its enabled plugins yet, so none load.
const enabledPlugins: string[] = [];

const client = createQueryClient();
const sync = startSync(client, {
  fetch: (input, init) => fetch(input, init),
  lifecycle: pageLifecycle,
  origin: "",
});
void loadRegistry(catalogue, enabledPlugins).then(sync.setRegistry);
if (import.meta.env.PROD) void registerServiceWorker();

const root = document.getElementById("root");
if (!root) throw new Error("index.html needs #root");
createRoot(root).render(
  <StudioProvider client={client} sync={sync}>
    {null}
  </StudioProvider>,
);
