import React from "react";
import ReactDOM from "react-dom/client";
import VerifyPage from "./VerifyPage";
import "../styles.css";

// Sem rede depois da primeira visita (service worker gerado no build: verify-pwa.ts).
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => { void navigator.serviceWorker.register("/v-sw.js", { scope: "/v" }); });
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <VerifyPage />
  </React.StrictMode>,
);
