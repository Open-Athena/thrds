/**
 * The entry `slck versions` serves (`pnpm build:versions`, vendored into the Python package): the page computes
 * everything from the local server's raw history (`/api/raw`), and loads images from its `/api/blob`.
 */
import { engineApi, rawLoader } from "./data.js";
import { mount } from "./main.js";

mount(engineApi(rawLoader()));
