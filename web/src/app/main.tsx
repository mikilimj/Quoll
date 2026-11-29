import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

const container = document.getElementById("root");
if (!container) {
  throw new Error("Missing Quoll app container");
}

createRoot(container).render(
  <StrictMode>
    <main>
      <h1>Quoll</h1>
    </main>
  </StrictMode>,
);
