import { createRoot } from "react-dom/client";

import { McpApp } from "./app";
import "./app.css";

const root = document.getElementById("root");
if (root) createRoot(root).render(<McpApp />);
