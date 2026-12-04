import { describe, expect, it } from "vitest";
import { loadAppConfig } from "./app.config.js";

const required = {
  DATABASE_URL: "postgres://localhost/db",
  AUTH_ISSUER: "http://issuer",
  AUTH_AUDIENCE: "api",
  AUTH_JWKS_URL: "http://issuer/certs",
  KEYCLOAK_TOKEN_URL: "http://issuer/token",
  KEYCLOAK_ADMIN_URL: "http://admin",
  KEYCLOAK_ADMIN_CLIENT_ID: "client",
  KEYCLOAK_ADMIN_CLIENT_SECRET: "secret",
  SMTP_HOST: "localhost",
  SMTP_PORT: "1025",
  SMTP_FROM: "no-reply@example.com",
  UNSUBSCRIBE_TOKEN_SECRET: "secret",
};

describe("the mail settings", () => {
  it("default to plain SMTP without authentication, as Mailpit takes it", () => {
    expect(loadAppConfig(required).mail).toEqual({
      host: "localhost",
      port: 1025,
      ssl: false,
      starttls: false,
      user: undefined,
      password: undefined,
      from: "no-reply@example.com",
      fromName: "Phenomena Atlas",
    });
  });

  it("take Gmail's", () => {
    const mail = loadAppConfig({
      ...required,
      SMTP_HOST: "smtp.gmail.com",
      SMTP_PORT: "465",
      SMTP_SSL: "true",
      SMTP_USER: "atlas@gmail.com",
      SMTP_PASSWORD: "app-password",
      SMTP_FROM: "atlas@gmail.com",
      SMTP_FROM_NAME: "Atlas",
    }).mail;

    expect(mail).toMatchObject({
      host: "smtp.gmail.com",
      port: 465,
      ssl: true,
      user: "atlas@gmail.com",
      password: "app-password",
      from: "atlas@gmail.com",
      fromName: "Atlas",
    });
  });

  it.each(["SMTP_HOST", "SMTP_PORT", "SMTP_FROM"])("refuse to start without %s", (name) => {
    expect(() => loadAppConfig({ ...required, [name]: "" })).toThrow(`${name} is not set.`);
  });

  it("refuse a port that is not a number", () => {
    expect(() => loadAppConfig({ ...required, SMTP_PORT: "smtp" })).toThrow("SMTP_PORT is not a port number.");
  });

  it("refuse a user without a password, and a password without a user", () => {
    expect(() => loadAppConfig({ ...required, SMTP_USER: "atlas@gmail.com" })).toThrow("set together");
    expect(() => loadAppConfig({ ...required, SMTP_PASSWORD: "app-password" })).toThrow("set together");
  });
});

describe("the unsubscribe token secret", () => {
  it("is read as it is", () => {
    expect(loadAppConfig({ ...required, UNSUBSCRIBE_TOKEN_SECRET: "a-deployment-secret" }).unsubscribeTokenSecret).toBe("a-deployment-secret");
  });

  it("is required, with no default", () => {
    expect(() => loadAppConfig({ ...required, UNSUBSCRIBE_TOKEN_SECRET: "" })).toThrow("UNSUBSCRIBE_TOKEN_SECRET is not set.");
    const without: Record<string, string> = { ...required };
    delete without.UNSUBSCRIBE_TOKEN_SECRET;
    expect(() => loadAppConfig(without)).toThrow("UNSUBSCRIBE_TOKEN_SECRET is not set.");
  });
});
