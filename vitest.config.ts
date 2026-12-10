import swc from "unplugin-swc";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // NestJS dependency injection needs decorator metadata, which only SWC emits here.
  plugins: [swc.vite({ module: { type: "es6" } })],
  test: {
    include: ["tests/**/*.e2e-spec.ts", "src/**/*.spec.ts"],
    globalSetup: ["tests/global-setup.ts"],
    // Starting PostGIS takes longer than the default when Docker has to emulate it.
    hookTimeout: 120_000,
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      // Command-line entry points are run by hand or by the deployment, not by the suite.
      exclude: ["src/**/*.spec.ts", "src/main.ts", "src/migrate.ts", "src/load-regions.ts", "src/set-role.ts"],
      reporter: ["text-summary", "html", "json-summary"],
      // A ratchet, a point under what the suite reached, so that a timing-dependent branch does
      // not fail it. Raise it when coverage rises; never lower it to let a change through.
      thresholds: { statements: 97, branches: 92, functions: 97, lines: 97 },
    },
  },
});
