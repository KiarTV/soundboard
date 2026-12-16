import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/archivo/wdth.css";
import "./styles.css";
import { App } from "./App";
import { Gate } from "./Gate";

const root = document.getElementById("root");
if (!root) throw new Error("#root missing in index.html");

createRoot(root).render(
  <StrictMode>
    <Gate>{(account) => <App account={account} />}</Gate>
  </StrictMode>,
);
