import { createRoot } from "react-dom/client";
import { lan } from "./model";
import "./style.css";
import "./navigation/navigation.css";
import { T2App } from "./t2/App";

createRoot(document.getElementById("root")!).render(<T2App />);

if (!lan && window.isSecureContext && "serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {
    // Storage restrictions can disable offline launch. Keep the online app usable.
    console.warn("云途离线提示页未启用。");
  });
}
