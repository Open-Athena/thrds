/**
 * The entry `slck versions` and `thrds ui` serve (`pnpm build:versions`, vendored into the Python package). A viewer
 * page computes everything from its server's raw history (`<base>/api/raw`), loads images from its `/api/blob`, asks
 * it what `push` and `promote` would do (`/api/plan`), and writes the page's edits through it (`/api/thread/<file>`);
 * its `base` is its own directory (`pageBase`): `""` under `slck versions`, a session's `/s/<path>` under `thrds ui`,
 * whose list page (`sessions.html`, marked `data-page="sessions"`) is `sessions.tsx`.
 */
import { engineApi, pageBase, rawLoader, serverBlobs, serverEdits, serverPlans } from "./data.js";
import { mount } from "./main.js";
import { mountSessions } from "./sessions.js";

const root = document.getElementById("root")!;
if (root.dataset.page === "sessions") {
  mountSessions(root);
} else {
  const base = pageBase(location.pathname);
  mount(engineApi(rawLoader(base), serverBlobs(base), serverPlans(base), serverEdits(base)), root, base === "" ? undefined : "/");
}
