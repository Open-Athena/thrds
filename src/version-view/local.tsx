/**
 * The entry `slck versions` serves (`pnpm build:versions`, vendored into the Python package): the page computes
 * everything from the local server's raw history (`/api/raw`), loads images from its `/api/blob`, asks it what
 * `push` and `promote` would do (`/api/plan`), and writes the page's edits through it (`/api/thread/<file>`).
 */
import { engineApi, rawLoader, serverBlobs, serverEdits, serverPlans } from "./data.js";
import { mount } from "./main.js";

mount(engineApi(rawLoader(), serverBlobs(), serverPlans(), serverEdits()));
