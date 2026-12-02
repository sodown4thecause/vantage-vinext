import { mountPanel } from "../../src/lib/panel";
import "./style.css";

const root = document.getElementById("app");
if (root) mountPanel(root);
