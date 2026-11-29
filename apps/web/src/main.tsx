import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { setActingProfile } from "./api/client";
import { App } from "./App";
import { PROFILE_KEY, readStored } from "./lib/storage";
import { listenForInstallPrompt } from "./pwa/installHint";
import { registerServiceWorker } from "./pwa/serviceWorker";
import { applyStoredTheme } from "./shell/theme";
import "./styles/app.css";

applyStoredTheme();
// Installed-app plumbing: the browser's install offer can come before the first render.
listenForInstallPrompt();
registerServiceWorker();
// Requests carry the remembered profile from the first one on; the profile provider confirms it still exists.
setActingProfile(readStored(PROFILE_KEY));

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root element");

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
