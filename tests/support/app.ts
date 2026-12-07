import type { NestExpressApplication } from "@nestjs/platform-express";
import { inject } from "vitest";
import { createApp } from "../../src/app.js";
import { loadAppConfig } from "../../src/configs/app.config.js";
import { testAuthEnv } from "./keycloak.js";
import { testMailEnv } from "./mailpit.js";

export const testWebOrigin = "http://localhost:3000";

/** The key the test application signs unsubscribe links with, so that a spec can build them too. */
export const testUnsubscribeTokenSecret = "test-only-unsubscribe-token-secret";

/**
 * The application as main.ts builds it, against the test database and Keycloak, with responses
 * validated and no job workers, so that what a spec queues stays queued for it to check.
 * `overrides` replace environment variables, such as to give it a wrong secret or another
 * database.
 */
export async function startTestApp(overrides: Record<string, string> = {}): Promise<NestExpressApplication> {
  const app = await createApp(
    loadAppConfig({
      WEB_ORIGIN: testWebOrigin,
      VALIDATE_RESPONSES: "true",
      JOB_WORKERS: "false",
      DATABASE_URL: inject("databaseUrl"),
      ...testAuthEnv(),
      ...testMailEnv(),
      UNSUBSCRIBE_TOKEN_SECRET: testUnsubscribeTokenSecret,
      ...overrides,
    }),
  );
  await app.init();
  return app;
}
