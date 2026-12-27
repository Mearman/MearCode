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
  let missing = account.missing ?? [];
  let verified = false;
  const secondFactors = account.secondFactors ?? [];
  const signIn = { status: "needs_identifier" };
  const signUp = { status: "missing_requirements" };
  const answer = (call: string, error: unknown = null) => {
    calls.push(call);
    return Promise.resolve({ error });
  };
  const passSecondFactor = (method: string) => (input: { readonly code: string }) => {
    signIn.status = "complete";
    return answer(`${method} ${input.code}`);
  };
  const updateSignUp = () => {
    if (verified && missing.length === 0) signUp.status = "complete";
  };
  const flow: EmailSignIn = {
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
      finalize: () => answer("signed in"),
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
      finalize: () => answer("signed up"),
    },
  };
  return { flow, calls };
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
