/**
 * The entry `slck versions` serves (`pnpm build:versions`, vendored into the Python package): the page computes
 * everything from the local server's raw history (`/api/raw`), loads images from its `/api/blob`, and asks it what
 * `push` and `promote` would do (`/api/plan`).
 */
import { engineApi, rawLoader, serverBlobs, serverPlans } from "./data.js";
import { mount } from "./main.js";

mount(engineApi(rawLoader(), serverBlobs(), serverPlans()));
