# phenomena-atlas-api
API for the phenomena atlas project

### Updating the Keycloak realm

In dev mode Keycloak keeps its data inside the container, and the realm file
(`keycloak/phenomena-atlas-realm.json`) is only imported when the container is
created. After changing that file, recreate the container to apply it:

    docker compose up -d --force-recreate keycloak

Changes made in the Keycloak admin console are lost when the container is
recreated, so persist any realm change in the JSON file.

Self-service registration is enabled (`registrationAllowed`), so the login
page shows a "Register" link. Email verification (`verifyEmail`) is on: a new
account must follow the link in the verification mail before signing in.
Locally that mail lands in Mailpit (see "Email" below).

A person changes their own email through Keycloak's "update email" action
(`UPDATE_EMAIL`), which the web starts from their profile: Keycloak sends a
link to the new address and changes the email only when it is followed, so the
old one keeps working until then. `PUT /accounts/me/profile` does not change
the email. An admin's change of someone else's email is trusted and needs no
link. While a change is pending, each sign-in shows Keycloak's "update email"
page first, where the person resends the link or keeps their current address.
The web client's base URL is the web's `/auth/refresh`, which refreshes the
session's tokens and goes on to the account page, so Keycloak's pages link back
to it and a confirmed email shows at once. See ADR 0028 in the system repository. The realm lists every required
action, since listing any replaces Keycloak's defaults.

### Editing account details

The API edits an account's first name, last name and email in Keycloak, with a
service account (the client `phenomena-atlas-account-admin` in the realm file).
It can only find and update users. See
`docs/adr/0014-account-details-are-edited-through-the-api.md` in the root
repository.

The API needs four settings, in `.env.example`: `KEYCLOAK_TOKEN_URL`,
`KEYCLOAK_ADMIN_URL`, `KEYCLOAK_ADMIN_CLIENT_ID` and `KEYCLOAK_ADMIN_CLIENT_SECRET`.
The secret in `.env.example` and in the realm file is for development only.
Deployments must set their own secret and give the same one to that client in
Keycloak. The API does not start without these settings.

If you already have a local `.env`, add them, then recreate Keycloak (see above)
so the realm has the new client.

### Email

Keycloak and the API send mail over SMTP. Locally, and in the tests, it goes to
[Mailpit](https://mailpit.axllent.org), which `docker compose up` starts and
which catches every message: open http://localhost:8025 to read the
verification and password reset mails Keycloak sends, and the notifications the
API sends. Nothing reaches a real inbox. Deployments use Gmail. See
`docs/adr/0027-email-over-smtp.md` in the root repository.

Both read the same `SMTP_*` variables, listed in `.env.example`. Keycloak's
realm file defaults them to the `mailpit` service, so locally only the API needs
them, pointing at `localhost`. A deployment sets them on both to Gmail:

    SMTP_HOST=smtp.gmail.com
    SMTP_PORT=465
    SMTP_SSL=true
    SMTP_USER=<the product's Gmail address>
    SMTP_PASSWORD=<an app password of that account>
    SMTP_FROM=<the same Gmail address>
    SMTP_FROM_NAME=Phenomena Atlas

The account is one created for the product, with 2-Step Verification on, which
Google requires before it issues an app password. Gmail sends from that account
only, so `SMTP_FROM` is its address.

Keycloak also needs `SMTP_AUTH=true` when a user and password are set. The API
does not start without `SMTP_HOST`, `SMTP_PORT` and `SMTP_FROM`.

### Unsubscribe links

Every notification mail carries a link that deletes its subscription without
signing in. The link holds the subscription's id and a signature over it, made
with a key only the API has, so nothing stored in the database is enough to
forge one. See `docs/adr/0029-index-worsening-notifications.md` in the root
repository.

The key is `UNSUBSCRIBE_TOKEN_SECRET`. The API does not start without it. The
value in `.env.example` is for development only; a deployment sets its own:

    openssl rand -base64 32

Changing it makes the link of every mail already sent useless; those people
sign in to unsubscribe. If you already have a local `.env`, add it.

### Notification mails

When a computation of a phenomenon's index finds regions worse than they were
within the phenomenon's window, the accounts that follow them get one mail
listing them (ADR 0029). Two pg-boss jobs do it, outside the computation: the
queue `index-alert-check` records which regions worsened, and
`notification-delivery` mails them. Three optional settings:

- `NOTIFICATIONS_ENABLED`: `false` turns off both jobs. On by default.
- `NOTIFICATIONS_DAILY_MAIL_LIMIT`: at most this many notification mails a day,
  counted in America/Mexico_City. 300 by default, because Gmail sends about
  500 a day for the whole account (ADR 0027) and that leaves about 200 for
  account mail. Past it, the rest of the day's notifications are not sent; the
  log says how many accounts were left out.
- `WEB_BASE_URL`: where the web is, for the links in the mail. The first
  `WEB_ORIGIN` by default.

The API never sends mail inside a request. A use case posts it to the `Mailbox`
(`src/libs/mail/`), which queues it as a job in the pg-boss queue `mail`, in the
same transaction as the change; a worker sends it and retries a failure. Today
it tells people when an admin changes their account details, at their new
address and, if the email changed, at the previous one too.

If you already have a local `.env`, add the `SMTP_*` lines from `.env.example`,
then recreate Keycloak (see above) so the realm has its SMTP settings.
