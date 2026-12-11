import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./retro/colors_and_type.css";
import "./retro/components.css";
import "./app.css";
import { App } from "./App.js";

createRoot(document.getElementById("root") as HTMLElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
