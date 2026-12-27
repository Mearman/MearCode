/**
 * Clerk's sign-in with an emailed code, for a client that shows its own form because Clerk's would
 * offer methods the build cannot finish. Every step returns what to show next.
 */

type Attempt = Promise<{ readonly error: unknown }>;
type CodeAttempt = (input: { readonly code: string }) => Attempt;

/** The parts of Clerk's `useSignIn` and `useSignUp` resources that the steps use. */
export interface EmailSignIn {
  readonly signIn: {
    readonly status: string | null;
    readonly supportedSecondFactors: ReadonlyArray<{ readonly strategy: string }>;
    readonly emailCode: {
      readonly sendCode: (input: { readonly emailAddress: string }) => Attempt;
      readonly verifyCode: CodeAttempt;
    };
    readonly mfa: {
      readonly sendEmailCode: () => Attempt;
      readonly verifyEmailCode: CodeAttempt;
      readonly sendPhoneCode: () => Attempt;
      readonly verifyPhoneCode: CodeAttempt;
      readonly verifyTOTP: CodeAttempt;
      readonly verifyBackupCode: CodeAttempt;
    };
    readonly finalize: () => Attempt;
  };
  readonly signUp: {
    readonly status: string | null;
    readonly missingFields: ReadonlyArray<string>;
    readonly unverifiedFields: ReadonlyArray<string>;
    readonly create: (input: { readonly emailAddress: string }) => Attempt;
    readonly update: (input: AccountDetails) => Attempt;
    readonly verifications: {
      readonly sendEmailCode: () => Attempt;
      readonly verifyEmailCode: CodeAttempt;
    };
    readonly finalize: () => Attempt;
  };
}

export interface AccountDetails {
  readonly legalAccepted?: boolean;
  readonly password?: string;
}

// In the order they are offered. A passkey is left out: it needs the app identity a fork lacks.
const SECOND_FACTORS = ["totp", "phone_code", "email_code", "backup_code"] as const;
export type SecondFactor = (typeof SECOND_FACTORS)[number];

export type EmailSignInStep =
  | { readonly kind: "code"; readonly account: "existing" | "new" }
  | {
      readonly kind: "secondFactor";
      readonly method: SecondFactor;
      readonly methods: ReadonlyArray<SecondFactor>;
    }
  /** A new account still needs these before its address is verified. */
  | { readonly kind: "details"; readonly needsPassword: boolean; readonly needsTerms: boolean }
  | { readonly kind: "done" }
  /** The account service asks for something this form cannot do, such as a challenge or a passkey. */
  | { readonly kind: "unsupported" };

/** `message` is the account service's own text, or undefined when it gave none. */
export type EmailSignInResult =
  | EmailSignInStep
  | { readonly kind: "error"; readonly message: string | undefined };

interface ServiceError {
  readonly code?: unknown;
  readonly message?: unknown;
  readonly longMessage?: unknown;
}

const isObject = (value: unknown): value is object => typeof value === "object" && value !== null;

/** What the service answered. Without an answer there is no code, only the client's error. */
function serviceError(error: unknown): ServiceError {
  if (!isObject(error)) return {};
  const first = "errors" in error && Array.isArray(error.errors) ? error.errors[0] : undefined;
  return isObject(first) ? first : error;
}

function failed(error: unknown): EmailSignInResult {
  const { code, longMessage, message } = serviceError(error);
  if (code === "factor_not_found") return { kind: "unsupported" };
  const text = [longMessage, message].find((value) => typeof value === "string" && value !== "");
  return { kind: "error", message: typeof text === "string" ? text : undefined };
}

async function finish(attempt: { readonly finalize: () => Attempt }): Promise<EmailSignInResult> {
  const { error } = await attempt.finalize();
  return error ? failed(error) : { kind: "done" };
}

/** Moves to `method`, sending its code when it has one. */
export async function chooseSecondFactor(
  { signIn }: EmailSignIn,
  method: SecondFactor,
): Promise<EmailSignInResult> {
  const send =
    method === "email_code"
      ? signIn.mfa.sendEmailCode
      : method === "phone_code"
        ? signIn.mfa.sendPhoneCode
        : undefined;
  const sent = await send?.();
  if (sent?.error) return failed(sent.error);
  return { kind: "secondFactor", method, methods: secondFactors(signIn) };
}

const secondFactors = (signIn: EmailSignIn["signIn"]) =>
  SECOND_FACTORS.filter((method) =>
    signIn.supportedSecondFactors.some(({ strategy }) => strategy === method),
  );

async function continueSignIn(flow: EmailSignIn): Promise<EmailSignInResult> {
  const { status } = flow.signIn;
  if (status === "complete") return finish(flow.signIn);
  const [method] = secondFactors(flow.signIn);
  if ((status === "needs_second_factor" || status === "needs_client_trust") && method) {
    return chooseSecondFactor(flow, method);
  }
  return { kind: "unsupported" };
}

async function continueSignUp({ signUp }: EmailSignIn): Promise<EmailSignInResult> {
  if (signUp.status === "complete") return finish(signUp);
  const { missingFields } = signUp;
  if (missingFields.some((field) => field !== "password" && field !== "legal_accepted")) {
    return { kind: "unsupported" };
  }
  if (missingFields.length > 0) {
    return {
      kind: "details",
      needsPassword: missingFields.includes("password"),
      needsTerms: missingFields.includes("legal_accepted"),
    };
  }
  if (!signUp.unverifiedFields.includes("email_address")) return { kind: "unsupported" };
  const { error } = await signUp.verifications.sendEmailCode();
  return error ? failed(error) : { kind: "code", account: "new" };
}

/** Sends a code to `emailAddress`, or starts a new account when there is none for it. */
export async function startEmailSignIn(
  flow: EmailSignIn,
  emailAddress: string,
): Promise<EmailSignInResult> {
  const sent = await flow.signIn.emailCode.sendCode({ emailAddress });
  if (!sent.error) return { kind: "code", account: "existing" };
  if (serviceError(sent.error).code !== "form_identifier_not_found") return failed(sent.error);
  const created = await flow.signUp.create({ emailAddress });
  return created.error ? failed(created.error) : continueSignUp(flow);
}

export async function resendEmailCode(
  { signIn, signUp }: EmailSignIn,
  account: "existing" | "new",
  emailAddress: string,
): Promise<EmailSignInResult> {
  const { error } = await (account === "new"
    ? signUp.verifications.sendEmailCode()
    : signIn.emailCode.sendCode({ emailAddress }));
  return error ? failed(error) : { kind: "code", account };
}

export async function submitEmailCode(
  flow: EmailSignIn,
  account: "existing" | "new",
  code: string,
): Promise<EmailSignInResult> {
  const { error } = await (account === "new"
    ? flow.signUp.verifications.verifyEmailCode({ code })
    : flow.signIn.emailCode.verifyCode({ code }));
  if (error) return failed(error);
  return account === "new" ? continueSignUp(flow) : continueSignIn(flow);
}

export async function submitSecondFactor(
  flow: EmailSignIn,
  method: SecondFactor,
  code: string,
): Promise<EmailSignInResult> {
  const { mfa } = flow.signIn;
  const verify = {
    totp: mfa.verifyTOTP,
    phone_code: mfa.verifyPhoneCode,
    email_code: mfa.verifyEmailCode,
    backup_code: mfa.verifyBackupCode,
  }[method];
  const { error } = await verify({ code });
  if (error) return failed(error);
  return flow.signIn.status === "complete" ? finish(flow.signIn) : { kind: "unsupported" };
}

export async function submitAccountDetails(
  flow: EmailSignIn,
  details: AccountDetails,
): Promise<EmailSignInResult> {
  const { error } = await flow.signUp.update(details);
  return error ? failed(error) : continueSignUp(flow);
}
