import React from "react";
import ReactDOM from "react-dom/client";

import { OperationsConsole } from "./OperationsConsole";
import "./styles.css";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <OperationsConsole />
  </React.StrictMode>,
);
