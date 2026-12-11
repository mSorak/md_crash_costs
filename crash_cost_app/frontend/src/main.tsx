import React from "react";
import ReactDOM from "react-dom/client";
import "maplibre-gl/dist/maplibre-gl.css";
import "./styles.css";
import "./report.css";
import { App } from "./App";
import { ReportPage } from "./components/ReportPage";
import { reportKeyFromUrl } from "./reportLink";

const reportKey = reportKeyFromUrl();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>{reportKey ? <ReportPage selectionKey={reportKey} /> : <App />}</React.StrictMode>,
);
