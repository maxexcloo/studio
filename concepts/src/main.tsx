import "@/kit/tokens.css";
import "@/kit/base.css";
import { createRoot } from "react-dom/client";

import { registerServiceWorker } from "@/platform/serviceWorker";
import { App } from "@/shell/App";

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root");
createRoot(root).render(<App />);
registerServiceWorker();
