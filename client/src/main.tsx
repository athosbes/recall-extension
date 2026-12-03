import { createRoot } from "react-dom/client";
import App from "./App";
import { applyStoredTheme } from "@/lib/theme";
import "./index.css";

// Before React paints: the provider keeps the class in step after this, but it
// can only do so in an effect, which is one white frame too late.
applyStoredTheme();

createRoot(document.getElementById("root")!).render(<App />);
