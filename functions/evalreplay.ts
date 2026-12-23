import { runReplay } from "./replay";
import { scheduled } from "./schedule";

export default scheduled("nightly-eval", () => runReplay());
