import { defineConfig } from "vitest/config";
import path from "node:path";

const root = path.resolve(import.meta.dirname);

export default defineConfig({
  root,
  resolve: {
    alias: {
      "@": path.resolve(root, "client", "src"),
      "@locales": path.resolve(root, "client", "public", "_locales"),
    },
  },
  test: {
    environment: "jsdom",
    include: ["client/**/*.test.ts", "client/**/*.test.tsx"],
    setupFiles: ["client/src/test/setup.ts"],
    // Well above what any single test needs, and that is the point.
    //
    // The component tests render real React trees in jsdom, and the files run in
    // parallel workers — so a case that takes 300ms on an idle machine takes
    // several seconds when every core is already busy, and the default 5s turned
    // a loaded CI runner into six red tests with nothing wrong in them. A
    // timeout is there to stop a hang, not to measure speed; the suite's total
    // run time is the thing worth watching, and it is not measured here.
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
});
