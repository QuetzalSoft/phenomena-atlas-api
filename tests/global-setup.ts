import { readFile } from "node:fs/promises";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { GenericContainer, Network, type StartedNetwork, type StartedTestContainer, Wait } from "testcontainers";
import type { TestProject } from "vitest/node";
import { sql } from "kysely";
import { createDatabase } from "../src/libs/db/database.js";
import { createMigrator, throwIfFailed } from "../src/libs/db/migrator.js";
import { templateDatabase } from "./support/database.js";
import { otherAudienceClientId, realm, testClientId, testUsernames, testUserProfile } from "./support/keycloak.js";

declare module "vitest" {
  export interface ProvidedContext {
    databaseUrl: string;
    /** Base URL of the test Keycloak, such as http://localhost:32768. */
    keycloakUrl: string;
    /** Base URL of the test Mailpit's web interface and API, such as http://localhost:32769. */
    mailpitUrl: string;
    /** Where the API reaches the test Mailpit's SMTP server. */
    mailpitSmtp: { host: string; port: number };
  }
}

/**
 * Starts one migrated PostGIS, one Keycloak and one Mailpit for the whole run, on the images
 * compose.yaml uses. Keycloak sends its mail to Mailpit over a network of their own.
 */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  // Under Bun, Testcontainers never sees the database become ready and Vitest exits 0
  // without running a test. Fail loudly instead of passing silently.
  if (process.versions.bun) {
    throw new Error("The tests need Node.js (see .node-version). `bun run` falls back to Bun when node is not installed.");
  }

  const network = await new Network().start();
  const [database, keycloak, mailpit] = await Promise.all([startDatabase(), startKeycloak(network), startMailpit(network)]);

  project.provide("databaseUrl", database.getConnectionUri());
  project.provide("keycloakUrl", `http://${keycloak.getHost()}:${keycloak.getMappedPort(8080)}`);
  project.provide("mailpitUrl", `http://${mailpit.getHost()}:${mailpit.getMappedPort(8025)}`);
  project.provide("mailpitSmtp", { host: mailpit.getHost(), port: mailpit.getMappedPort(1025) });
  return async () => {
    await Promise.all([database.stop(), keycloak.stop(), mailpit.stop()]);
    await network.stop();
  };
}

async function startDatabase() {
  const container = await new PostgreSqlContainer("postgis/postgis:18-3.6")
    // PostGIS only publishes amd64 images. On Apple silicon Docker runs this one emulated.
    .withPlatform("linux/amd64")
    // Hides the image's init scripts, which install PostGIS and other extensions in the
    // database on their own. A managed database does not, so the migrations must.
    .withTmpFs({ "/docker-entrypoint-initdb.d": "rw" })
    .start();

  const db = createDatabase(container.getConnectionUri());
  try {
    throwIfFailed(await createMigrator(db).migrateToLatest());
    // Nobody connects to the template, so a spec can clone it at any time. See support/database.ts.
    await sql`CREATE DATABASE ${sql.id(templateDatabase)} TEMPLATE ${sql.id(container.getDatabase())}`.execute(db);
  } finally {
    await db.destroy();
  }
  return container;
}

/** The network alias Keycloak reaches Mailpit by, which the realm's SMTP host defaults to. */
const mailpitAlias = "mailpit";

async function startMailpit(network: StartedNetwork): Promise<StartedTestContainer> {
  return new GenericContainer("axllent/mailpit:v1.33.1")
    .withNetwork(network)
    .withNetworkAliases(mailpitAlias)
    .withExposedPorts(1025, 8025)
    .withWaitStrategy(Wait.forHttp("/readyz", 8025).forStatusCode(200))
    .start();
}

async function startKeycloak(network: StartedNetwork): Promise<StartedTestContainer> {
  const realmFile = new URL("../keycloak/phenomena-atlas-realm.json", import.meta.url);
  const testRealm = withTestClients(JSON.parse(await readFile(realmFile, "utf8")) as RealmFile);

  return new GenericContainer("quay.io/keycloak/keycloak:26.8.1")
    .withCommand(["start-dev", "--import-realm"])
    .withNetwork(network)
    .withCopyContentToContainer([
      { content: JSON.stringify(testRealm), target: `/opt/keycloak/data/import/${realm}-realm.json` },
    ])
    .withExposedPorts(8080)
    .withWaitStrategy(Wait.forHttp(`/realms/${realm}`, 8080).forStatusCode(200))
    // Keycloak builds itself on every start-dev. Alone that takes about 95 seconds on an 8 core
    // laptop, longer while the emulated PostGIS starts and migrates beside it.
    .withStartupTimeout(300_000)
    .start();
}

interface RealmClient {
  clientId: string;
  directAccessGrantsEnabled?: boolean;
  protocolMappers?: unknown[];
  [key: string]: unknown;
}

interface RealmFile {
  clients: RealmClient[];
  users: unknown[];
  [key: string]: unknown;
}

// Copies of the real web client, so the tokens tests get carry exactly what the web gets.
// They allow logging in with a password, which the real client must not. Also adds the
// test users, so each spec can sign in as people no other spec touches.
function withTestClients(realmFile: RealmFile): RealmFile {
  const web = realmFile.clients.find((client) => client.clientId === "phenomena-atlas-web");
  if (!web) {
    throw new Error("The realm file has no phenomena-atlas-web client.");
  }
  return {
    ...realmFile,
    clients: [
      ...realmFile.clients,
      { ...web, clientId: testClientId, directAccessGrantsEnabled: true },
      { ...web, clientId: otherAudienceClientId, directAccessGrantsEnabled: true, protocolMappers: [] },
    ],
    users: [
      ...realmFile.users,
      ...testUsernames.map((username) => ({
        ...testUserProfile(username),
        emailVerified: true,
        enabled: true,
        credentials: [{ type: "password", value: username, temporary: false }],
      })),
    ],
  };
}
