/** The engine and the diff drawing (`rewrite-diff.tsx`), loaded once a diff is shown, so an app's main bundle leaves
 *  them out. */
import { lazy } from "react";

export const RewriteDiff = lazy(() => import("./rewrite-diff.js"));
