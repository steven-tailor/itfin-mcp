import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { decideMicrosoft, type MicrosoftProbe } from "../src/microsoftSignIn.js";

const WORKSPACE = "https://acme.itfin.io";
const MICROSOFT = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize?client_id=1";
const EMAIL = "me@acme.com";
const none: MicrosoftProbe = { hasPasswordInput: false, hasEmptyEmailInput: false };
const at = { x: 10, y: 20 };

describe("decideMicrosoft", () => {
  it("clicks the Microsoft button on the workspace login page, once", () => {
    const probe = { ...none, microsoftButton: at };
    expect(decideMicrosoft(`${WORKSPACE}/auth/login?back=%2F`, probe, EMAIL, WORKSPACE, false)).toEqual({ step: "microsoft-button", click: at });
    expect(decideMicrosoft(`${WORKSPACE}/auth/login`, probe, EMAIL, WORKSPACE, true)).toBeUndefined();
    expect(decideMicrosoft(`${WORKSPACE}/tracker`, probe, EMAIL, WORKSPACE, false)).toBeUndefined();
  });

  it("picks the account, types the login or stays signed in when Microsoft asks", () => {
    expect(decideMicrosoft(MICROSOFT, { ...none, accountChoice: at }, EMAIL, WORKSPACE, true)).toEqual({ step: "account", click: at });
    expect(decideMicrosoft(MICROSOFT, { ...none, hasEmptyEmailInput: true }, EMAIL, WORKSPACE, true)).toMatchObject({ step: "email", type: { text: EMAIL } });
    expect(decideMicrosoft(MICROSOFT, { ...none, staySignedIn: at }, EMAIL, WORKSPACE, true)).toEqual({ step: "stay-signed-in", click: at });
  });

  it("leaves a password page and any other page to the person", () => {
    expect(decideMicrosoft(MICROSOFT, { ...none, hasPasswordInput: true, hasEmptyEmailInput: true }, EMAIL, WORKSPACE, true)).toBeUndefined();
    expect(decideMicrosoft(MICROSOFT, none, EMAIL, WORKSPACE, true)).toBeUndefined();
  });

  it("ignores pages of other sites", () => {
    const probe = { ...none, hasEmptyEmailInput: true, accountChoice: at };
    for (const url of ["https://example.com/", "http://login.microsoftonline.com/", "https://login.microsoftonline.com.example.com/"]) {
      expect(decideMicrosoft(url, probe, EMAIL, WORKSPACE, false)).toBeUndefined();
    }
  });
});

describe("Microsoft account in config", () => {
  const base = { ITFIN_URL: WORKSPACE, ITFIN_CONFIG: "/nonexistent/config.json" };

  it("is off unless it is set", () => {
    expect(loadConfig(base).microsoftEmail).toBeUndefined();
    expect(loadConfig({ ...base, ITFIN_MICROSOFT_EMAIL: ` ${EMAIL} ` }).microsoftEmail).toBe(EMAIL);
  });

  it("refuses Google and Microsoft together", () => {
    expect(() => loadConfig({ ...base, ITFIN_MICROSOFT_EMAIL: EMAIL, ITFIN_GOOGLE_EMAIL: EMAIL })).toThrow("not both");
  });
});
