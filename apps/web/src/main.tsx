import { type ReactNode, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./index.css";

const rootElement = document.getElementById("root");

if (!rootElement) {
  throw new Error("The page is missing its root element.");
}

const show = (page: ReactNode) => createRoot(rootElement).render(<StrictMode>{page}</StrictMode>);

// Vite removes this from a production build, and the samples with it.
if (import.meta.env.DEV && window.location.pathname.startsWith("/sample")) {
  void import("./project/SamplePage").then(({ SamplePage }) => show(<SamplePage />));
} else {
  show(<App />);
}
