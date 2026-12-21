import { createRoot } from "react-dom/client";
import { TestingPanel } from "./testing-plugin";

createRoot(document.getElementById("issues")!).render(<TestingPanel />);
