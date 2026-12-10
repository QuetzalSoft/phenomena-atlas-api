import swc from "unplugin-swc";
import { defineConfig } from "vitest/config";

// The contract fuzzing of tests/contract-fuzz, apart from the main suite because it needs uv
// and takes minutes. The same containers and SWC transform as vitest.config.ts.
export default defineConfig({
  plugins: [swc.vite({ module: { type: "es6" } })],
  test: {
    include: ["tests/contract-fuzz/**/*.fuzz-spec.ts"],
    globalSetup: ["tests/global-setup.ts"],
    hookTimeout: 120_000,
    // Schemathesis runs for minutes, and the tokens it sends last as long as Keycloak's (5 min).
    testTimeout: 280_000,
  },
});
