import { describe, expect, it } from "vite-plus/test";

import {
  type EmailSignIn,
  resendEmailCode,
  startEmailSignIn,
  submitAccountDetails,
  submitEmailCode,
  submitSecondFactor,
  chooseSecondFactor,
} from "./emailSignIn.ts";

const NOT_FOUND = { errors: [{ code: "form_identifier_not_found", message: "No account." }] };

/** Stands in for the account service: one account, and what a new one still has to give. */
function accountService(account: {
  readonly exists: boolean;
  readonly secondFactors?: ReadonlyArray<string>;
  readonly missing?: ReadonlyArray<string>;
  readonly status?: string;
}) {
  const calls: string[] = [];
  const failures = new Map<string, unknown>();
  let losesSession = false;
  let hasSession = false;
  let missing = account.missing ?? [];
  let verified = false;
  const secondFactors = account.secondFactors ?? [];
  const signIn = { status: "needs_identifier" };
  const signUp = { status: "missing_requirements" };
  const answer = (call: string, error: unknown = null) => {
    calls.push(call);
    const failure = failures.get(call);
    failures.delete(call);
    return Promise.resolve({ error: failure ?? error });
  };
  const passSecondFactor = (method: string) => (input: { readonly code: string }) => {
    signIn.status = "complete";
    return answer(`${method} ${input.code}`);
  };
  /** Fails the next `call`, once. */
  const fail = (call: string, error: unknown) => {
    failures.set(call, error);
  };
  const updateSignUp = () => {
    if (verified && missing.length === 0) signUp.status = "complete";
  };
  const openSession = (call: string) => {
    hasSession = !losesSession && !failures.has(call);
    losesSession = false;
    return answer(call);
  };
  const flow: EmailSignIn = {
    hasSession: () => hasSession,
    openExistingSession: async () => {
      calls.push("open existing session");
      hasSession = !losesSession;
    },
    signIn: {
      get status() {
        return signIn.status;
      },
      supportedSecondFactors: secondFactors.map((strategy) => ({ strategy })),
      emailCode: {
        sendCode: () => answer("send sign-in code", account.exists ? null : NOT_FOUND),
        verifyCode: ({ code }) => {
          if (code !== "424242") {
            return answer("wrong code", { errors: [{ code: "x", message: "Incorrect code." }] });
          }
          signIn.status =
            account.status ?? (secondFactors.length > 0 ? "needs_second_factor" : "complete");
          return answer("verify sign-in code");
        },
      },
      mfa: {
        sendEmailCode: () => answer("send second email code"),
        verifyEmailCode: passSecondFactor("email"),
        sendPhoneCode: () => answer("send phone code"),
        verifyPhoneCode: passSecondFactor("phone"),
        verifyTOTP: passSecondFactor("app"),
        verifyBackupCode: passSecondFactor("backup"),
      },
      finalize: () => openSession("signed in"),
    },
    signUp: {
      get status() {
        return signUp.status;
      },
      get missingFields() {
        return missing;
      },
      get unverifiedFields() {
        return verified ? [] : ["email_address"];
      },
      create: () => answer("create account"),
      update: (input) => {
        missing = missing.filter(
          (field) =>
            !(field === "legal_accepted" && input.legalAccepted) &&
            !(field === "password" && input.password),
        );
        updateSignUp();
        return answer("update account");
      },
      verifications: {
        sendEmailCode: () => answer("send sign-up code"),
        verifyEmailCode: () => {
          verified = true;
          updateSignUp();
          return answer("verify sign-up code");
        },
      },
      finalize: () => openSession("signed up"),
    },
  };
  /** Lets the next last step report success without a session, as Clerk does while offline. */
  const loseSession = () => {
    losesSession = true;
  };
  return { flow, calls, fail, loseSession };
}

describe("email sign-in", () => {
  it("signs in to an account with the emailed code", async () => {
    const { flow, calls } = accountService({ exists: true });
    expect(await startEmailSignIn(flow, "me@example.com")).toEqual({
      kind: "code",
      account: "existing",
    });
    expect(await submitEmailCode(flow, "existing", "000000")).toEqual({
      kind: "error",
      message: "Incorrect code.",
    });
    expect(await submitEmailCode(flow, "existing", "424242")).toEqual({ kind: "done" });
    expect(calls.at(-1)).toBe("signed in");
  });

  it("asks for the second factor and lets a backup code stand in for the app", async () => {
    const { flow, calls } = accountService({
      exists: true,
      secondFactors: ["passkey", "backup_code", "totp"],
    });
    await startEmailSignIn(flow, "me@example.com");
    const step = await submitEmailCode(flow, "existing", "424242");
    expect(step).toEqual({
      kind: "secondFactor",
      method: "totp",
      methods: ["totp", "backup_code"],
    });
    expect(calls).not.toContain("signed in");
    expect(await chooseSecondFactor(flow, "backup_code")).toMatchObject({ method: "backup_code" });
    expect(await submitSecondFactor(flow, "backup_code", "abcd")).toEqual({ kind: "done" });
    expect(calls.slice(-2)).toEqual(["backup abcd", "signed in"]);
  });

  it("sends a second code when that is the factor an untrusted device needs", async () => {
    const { flow, calls } = accountService({
      exists: true,
      secondFactors: ["email_code"],
      status: "needs_client_trust",
    });
    await startEmailSignIn(flow, "me@example.com");
    expect(await submitEmailCode(flow, "existing", "424242")).toMatchObject({
      kind: "secondFactor",
      method: "email_code",
    });
    expect(calls.at(-1)).toBe("send second email code");
  });

  it.each([
    ["totp", "app 42", undefined],
    ["phone_code", "phone 42", "send phone code"],
    ["email_code", "email 42", "send second email code"],
    ["backup_code", "backup 42", undefined],
  ] as const)("passes the second factor %s", async (method, verified, sent) => {
    const { flow, calls } = accountService({ exists: true, secondFactors: [method] });
    await startEmailSignIn(flow, "me@example.com");
    expect(await submitEmailCode(flow, "existing", "424242")).toEqual({
      kind: "secondFactor",
      method,
      methods: [method],
    });
    expect(calls.at(-1)).toBe(sent ?? "verify sign-in code");
    expect(await submitSecondFactor(flow, method, "42")).toEqual({ kind: "done" });
    expect(calls.slice(-2)).toEqual([verified, "signed in"]);
  });

  it.each([
    ["the service refuses", { errors: [{ code: "x", message: "Too many texts." }] }],
    ["the factor is gone", { code: "factor_not_found", message: "Phone code factor not found" }],
  ])("still offers backup codes when %s to send the second code", async (_case, refusal) => {
    const { flow, fail } = accountService({
      exists: true,
      secondFactors: ["phone_code", "backup_code"],
    });
    await startEmailSignIn(flow, "me@example.com");
    fail("send phone code", refusal);
    expect(await submitEmailCode(flow, "existing", "424242")).toEqual({
      kind: "secondFactor",
      method: "phone_code",
      methods: ["phone_code", "backup_code"],
      unsent:
        "errors" in refusal
          ? { kind: "error", message: "Too many texts." }
          : { kind: "unsupported" },
    });
    expect(await chooseSecondFactor(flow, "phone_code")).not.toHaveProperty("unsent");
    expect(await submitSecondFactor(flow, "backup_code", "42")).toEqual({ kind: "done" });
  });

  it("finishes a sign-in whose last step failed without using its code again", async () => {
    const offline = { code: "network_error", message: "ClerkJS: Network error at https://x" };
    const failed = { kind: "error", message: undefined };

    const plain = accountService({ exists: true });
    await startEmailSignIn(plain.flow, "me@example.com");
    plain.fail("signed in", offline);
    expect(await submitEmailCode(plain.flow, "existing", "424242")).toEqual(failed);
    expect(await submitEmailCode(plain.flow, "existing", "424242")).toEqual({ kind: "done" });
    expect(plain.calls.filter((call) => call === "verify sign-in code")).toHaveLength(1);

    const silent = accountService({ exists: true });
    await startEmailSignIn(silent.flow, "me@example.com");
    silent.loseSession();
    expect(await submitEmailCode(silent.flow, "existing", "424242")).toEqual(failed);
    expect(await submitEmailCode(silent.flow, "existing", "424242")).toEqual({ kind: "done" });

    const second = accountService({ exists: true, secondFactors: ["totp"] });
    await startEmailSignIn(second.flow, "me@example.com");
    await submitEmailCode(second.flow, "existing", "424242");
    second.fail("signed in", offline);
    expect(await submitSecondFactor(second.flow, "totp", "42")).toEqual(failed);
    expect(await submitSecondFactor(second.flow, "totp", "42")).toEqual({ kind: "done" });
    expect(second.calls.filter((call) => call === "app 42")).toHaveLength(1);

    const created = accountService({ exists: false });
    await startEmailSignIn(created.flow, "new@example.com");
    created.fail("signed up", offline);
    expect(await submitEmailCode(created.flow, "new", "424242")).toEqual(failed);
    expect(await submitEmailCode(created.flow, "new", "424242")).toEqual({ kind: "done" });
    expect(created.calls.filter((call) => call === "verify sign-up code")).toHaveLength(1);
  });

  it("opens the session that the service says is there already", async () => {
    const exists = { errors: [{ code: "session_exists", message: "You're already signed in." }] };
    const existing = accountService({ exists: true });
    existing.fail("send sign-in code", exists);
    expect(await startEmailSignIn(existing.flow, "me@example.com")).toEqual({ kind: "done" });
    expect(existing.calls.at(-1)).toBe("open existing session");

    const created = accountService({ exists: false });
    created.fail("create account", exists);
    expect(await startEmailSignIn(created.flow, "new@example.com")).toEqual({ kind: "done" });

    const gone = accountService({ exists: true });
    gone.fail("send sign-in code", exists);
    gone.loseSession();
    expect(await startEmailSignIn(gone.flow, "me@example.com")).toEqual({
      kind: "error",
      message: "You're already signed in.",
    });
  });

  it.each([
    { errors: [{ code: "requires_captcha", message: "Captcha required" }] },
    { errors: [{ code: "captcha_missing_token", message: "Token missing" }] },
    { code: "captcha_unavailable", message: "Captcha is not supported" },
  ])("says a sign-in is unsupported when it needs a captcha: %o", async (refusal) => {
    const existing = accountService({ exists: true });
    existing.fail("send sign-in code", refusal);
    expect(await startEmailSignIn(existing.flow, "me@example.com")).toEqual({
      kind: "unsupported",
    });
    const created = accountService({ exists: false });
    created.fail("create account", refusal);
    expect(await startEmailSignIn(created.flow, "new@example.com")).toEqual({
      kind: "unsupported",
    });
  });

  it("says a sign-in is unsupported when the account takes no emailed code", async () => {
    const { flow, fail } = accountService({ exists: true });
    fail("send sign-in code", { code: "factor_not_found", message: "Email code factor not found" });
    expect(await startEmailSignIn(flow, "me@example.com")).toEqual({ kind: "unsupported" });
  });

  it("makes a new account only with the terms accepted, then verifies its address", async () => {
    const { flow, calls } = accountService({
      exists: false,
      missing: ["legal_accepted", "password"],
    });
    expect(await startEmailSignIn(flow, "new@example.com")).toEqual({
      kind: "details",
      needsPassword: true,
      needsTerms: true,
    });
    expect(calls).not.toContain("send sign-up code");
    expect(
      await submitAccountDetails(flow, { legalAccepted: true, password: "correct horse" }),
    ).toEqual({ kind: "code", account: "new" });
    expect(await resendEmailCode(flow, "new", "new@example.com")).toEqual({
      kind: "code",
      account: "new",
    });
    expect(await submitEmailCode(flow, "new", "424242")).toEqual({ kind: "done" });
    expect(calls.at(-1)).toBe("signed up");
  });

  it("stops, and never claims success, when the service asks for something this form lacks", async () => {
    const newAccount = accountService({ exists: false, missing: ["protect_check"] });
    expect(await startEmailSignIn(newAccount.flow, "new@example.com")).toEqual({
      kind: "unsupported",
    });
    const passkeyOnly = accountService({ exists: true, secondFactors: ["passkey"] });
    await startEmailSignIn(passkeyOnly.flow, "me@example.com");
    expect(await submitEmailCode(passkeyOnly.flow, "existing", "424242")).toEqual({
      kind: "unsupported",
    });
    const challenged = accountService({ exists: true, status: "needs_protect_check" });
    await startEmailSignIn(challenged.flow, "me@example.com");
    expect(await submitEmailCode(challenged.flow, "existing", "424242")).toEqual({
      kind: "unsupported",
    });
  });
});
