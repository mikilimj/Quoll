import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { BrowserRepository } from "../lib/browser";
import "../styles/app.css";

const container = document.getElementById("root");
if (!container) throw new Error("Missing Quoll app container");

createRoot(container).render(
  <StrictMode>
    <App data={new BrowserRepository()} />
  </StrictMode>,
);
