# Phenomena Atlas API

The API behind Phenomena Atlas. It owns the domain and is the only component with
database access.

## Read the system context first

This repository is one component of a larger product. The context that explains how it
fits together lives in the system repository, `QuetzalSoft/phenomena-atlas`:

- `contracts/main.tsp` - the contract this API must implement (compiled to
  `contracts/generated/openapi.yaml`, which is the document to read)
- `docs/domain.md` - the shared vocabulary
- `docs/release.md` - how a change crossing components is shipped
- `docs/architecture.md` - why things are split this way

If this repository is cloned on its own, that context is missing. Clone the workspace
instead and this becomes automatic:

```sh
git clone git@github.com:QuetzalSoft/phenomena-atlas.git
cd phenomena-atlas && ./scripts/bootstrap.sh
```

That places this repository at `phenomena-atlas/api/`, where the system `AGENTS.md` is
inherited from the parent directory.

## The contract comes first

This API does not define its own interface. `contracts/main.tsp` in the system
repository does, and it is written before the implementation. It is consumed here as the
pinned package `@quetzalsoft/phenomena-atlas-contract`, which carries both the OpenAPI
document and TypeScript types.

Changing what this API exposes means changing the contract first, in a separate pull
request, in the system repository. Implementing a response shape that the pinned
contract version does not describe is a bug even when every test here passes.

The conformance test that proves this API matches its contract is a blocking test. It
is never skipped, never marked flaky, and never merged red.

## Stack

TypeScript on NestJS, running on the active Node.js LTS, with Bun as the package manager.
PostgreSQL with PostGIS, accessed through Kysely.

`docs/architecture.md` describes how the code is structured, following
domain-driven-hexagon. Read it before adding a module or a use case. The conformance test
validates real responses against the pinned OpenAPI document, as described there. Why this
stack was chosen is in ADR 0006 in the system repository.

## Commands

The contract package comes from GitHub Packages, so installing needs `GITHUB_TOKEN` set to
a token with `read:packages` (`export GITHUB_TOKEN=$(gh auth token)` after
`gh auth refresh -s read:packages`). Copy `.env.example` to `.env` for local settings; the
scripts load it through Node's `--env-file`, and a variable already set in the environment
wins.

Node.js (`.node-version`) and Docker are required. `bun run` falls back to Bun when `node`
is not installed, and under Bun Testcontainers hangs, so the test setup refuses to run there.

```sh
bun install
docker compose up -d --wait            # PostGIS on :5432, Keycloak on :8080, Mailpit on :8025
bun run build && bun run migrate       # apply pending migrations; `migrate down` reverts one
bun run set-role 00000000-0000-4000-8000-000000000001 admin   # make the realm's `admin` user an admin
bun run load-regions # load version 1 of the region partition; see below
bun run dev          # watch mode on :8000
bun run jobs:dashboard  # pg-boss's dashboard of queues, jobs and schedules on :3100, clear of the web E2E site on :3200
bun run build && bun run start
bun run typecheck
bun run lint
bun run test         # specs against PostGIS, Keycloak and Mailpit from Testcontainers, response validation on
bun run test:coverage  # the same, failing under the coverage thresholds in vitest.config.ts (CI runs this)
bun run test:contract-fuzz  # Schemathesis against the running API and the pinned contract; needs uv
```

Keycloak's realm comes from `keycloak/phenomena-atlas-realm.json`, imported when the
container is created. It has the web client, a `dev` user with password `dev` and an `admin`
user with password `admin` and a fixed id, so `set-role` can make it an admin before it
first signs in. The Keycloak admin console, a separate login, is at
http://localhost:8080/admin with `admin`/`admin`. Recreate the container after editing the
file: `docker compose up -d --force-recreate keycloak`. These credentials are for local
development only.

`bun run set-role <email | identity provider user id> <user | analyst | admin>` is how an
operator sets a role outside the API: making the first admin of an environment, or
recovering when every admin is lost. An email only finds someone who has signed in at
least once; an identity provider id creates the account if needed.

`bun run load-regions` builds version 1 of the region partition from INEGI and IMEPLAN data
(ADR 0010 in the system repository) and refuses when a partition exists. It downloads the
sources into `.cache/region-sources/` on first run and reuses them after; `--refresh`
downloads them again. It takes a few seconds once the downloads are cached.

pg-boss's schema is installed by `bun run migrate`, never by pg-boss, which starts with
`migrate: false` (ADR 0018 in the system repository). `pg-boss` is pinned exactly. A bump that
changes its schema version (`pgboss.schema` in its `package.json`) needs a new migration that
runs `getMigrationPlans("pgboss", <previous version>)`, frozen in `database/pg-boss/` like
`12.40.0-install.sql`; without it the API refuses to start, and so do the tests.
`JOB_WORKERS=false` runs the API without working jobs, which includes sending mail.

Mail goes over SMTP: to Mailpit locally and in the tests (its inbox is http://localhost:8025),
to Gmail in deployments (ADR 0027 in the system repository). Keycloak and the API read the
same `SMTP_*` variables; the README's "Email" section lists them. The realm has `verifyEmail`
on. A person's own email changes only through Keycloak's `UPDATE_EMAIL` action, and an admin's
change counts as verified (ADR 0028), so no API test has to confirm an email. `bun run jobs:dashboard` serves
`@pg-boss/dashboard` on http://localhost:3100, over `DATABASE_URL`; it can also retry and
cancel jobs, so add `PGBOSS_DASHBOARD_READ_ONLY=true` to only look.

Bun uses the isolated linker (`bunfig.toml`). The hoisted layout resolved
`express-openapi-validator`'s `ajv-draft-04` against ESLint's `ajv` 6 and broke at startup.

## Conventions

- All project text is English: code, comments, commits, documentation.
- `main` is production, `develop` integrates the sprint (ADR 0005 in the system
  repository). Branch off `develop` and open pull requests into it. `main` only takes
  releases from `develop` and fixes from `hotfix/*`.
- Domain rules are enforced here. A client-side check is a convenience, never the thing
  that protects an invariant.

## `main` and `develop` are protected

This repository is public. Both branches require a pull request and one approving
review, and cannot be deleted or force-pushed. `main` also only accepts merge commits
and requires the `source-branch` check, which rejects pull requests that do not come
from `develop` or `hotfix/*`. Organisation admins can bypass all of it, including
pushing straight to `main`; that is an escape hatch, not a route.

Both branches also require the `test` check (`.github/workflows/test.yml`): typecheck,
lint, build and the full suite with coverage, PostGIS, Keycloak and Mailpit included. It runs on every pull
request with no paths filter, because a required check that never reports blocks the
merge. Installing needs the contract package, which is private: this repository has read
access to it under the package's "Manage Actions access" settings, and losing that access
shows up as a 403 in the install step.
