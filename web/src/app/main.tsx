import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Runtime } from "./Runtime";
import "../styles/app.css";

const container = document.getElementById("root");
if (!container) throw new Error("Missing Quoll app container");

createRoot(container).render(
  <StrictMode>
    <Runtime />
  </StrictMode>,
);
