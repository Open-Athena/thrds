/** isomorphic-git uses a global `Buffer`, which browsers don't have: `build-site.mjs` injects this one. */
export { Buffer } from "buffer";
