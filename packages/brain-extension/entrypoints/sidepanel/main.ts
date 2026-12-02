import { mountPanel } from "../../src/lib/panel";
import "../../src/styles/panel.css";

const root = document.getElementById("app");
if (root) mountPanel(root);
