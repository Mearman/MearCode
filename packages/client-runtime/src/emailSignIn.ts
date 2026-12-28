/**
 * Clerk's sign-in with an emailed code, for a client that shows its own form because Clerk's would
 * offer methods the build cannot finish. Every step returns what to show next. Pass one `EmailSignIn`
 * to all steps of a sign-in: Clerk's hooks hand out a new, empty one once it has a session.
 */

type Attempt = Promise<{ readonly error: unknown }>;
type CodeAttempt = (input: { readonly code: string }) => Attempt;

/** The parts of Clerk's `useSignIn` and `useSignUp` resources that the steps use. */
export interface EmailSignIn {
  /** Whether Clerk has a session now. `finalize` reports no error when it could not load one. */
  readonly hasSession: () => boolean;
  /** Makes the session that this device already has at the service the active one, if any. */
  readonly openExistingSession: () => Promise<void>;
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
      /** Why the code for `method` could not be sent. The other methods can still work. */
      readonly unsent?: EmailSignInFailure;
    }
  /** A new account still needs these before its address is verified. */
  | { readonly kind: "details"; readonly needsPassword: boolean; readonly needsTerms: boolean }
  | { readonly kind: "done" }
  /** The account service asks for something this form cannot do, such as a challenge or a passkey. */
  | { readonly kind: "unsupported" };

export type EmailSignInFailure =
  | { readonly kind: "unsupported" }
  /** `message` is the account service's own text, or undefined when it did not answer. */
  | { readonly kind: "error"; readonly message: string | undefined };

export type EmailSignInResult = EmailSignInStep | EmailSignInFailure;

const isObject = (value: unknown): value is object => typeof value === "object" && value !== null;

/** The first error that the account service answered with, or undefined when it did not answer. */
function serviceError(error: unknown): object | undefined {
  if (!isObject(error) || !("errors" in error) || !Array.isArray(error.errors)) return undefined;
  const first: unknown = error.errors[0];
  return isObject(first) ? first : undefined;
}

/** The service's code, or the SDK's own for what it noticed before asking. */
function errorCode(error: unknown): unknown {
  const source = serviceError(error) ?? error;
  return isObject(source) && "code" in source ? source.code : undefined;
}

/** What the SDK itself throws, such as for a lost connection, is not meant for people to read. */
function serviceMessage(error: unknown): string | undefined {
  const answer = serviceError(error);
  if (answer === undefined) return undefined;
  const texts: ReadonlyArray<unknown> = [
    "longMessage" in answer ? answer.longMessage : undefined,
    "message" in answer ? answer.message : undefined,
  ];
  return texts.find((text): text is string => typeof text === "string" && text !== "");
}

// A captcha needs a browser: the service asks for one, or the SDK notices that it cannot show it.
const UNSUPPORTED_CODES: ReadonlySet<unknown> = new Set([
  "captcha_invalid",
  "captcha_missing_token",
  "captcha_not_enabled",
  "captcha_unavailable",
  "factor_not_found",
  "requires_captcha",
]);

const failed = (error: unknown): EmailSignInFailure =>
  UNSUPPORTED_CODES.has(errorCode(error))
    ? { kind: "unsupported" }
    : { kind: "error", message: serviceMessage(error) };

/** As Clerk's own dialog does, takes a refusal because of a session as a reason to open it. */
async function refused(flow: EmailSignIn, error: unknown): Promise<EmailSignInResult> {
  if (errorCode(error) !== "session_exists") return failed(error);
  await flow.openExistingSession();
  return flow.hasSession() ? { kind: "done" } : failed(error);
}

async function finish(
  { hasSession }: EmailSignIn,
  attempt: { readonly finalize: () => Attempt },
): Promise<EmailSignInResult> {
  const { error } = await attempt.finalize();
  if (error) return failed(error);
  return hasSession() ? { kind: "done" } : { kind: "error", message: undefined };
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
  // The first factor is spent by now, so a failed send must still lead to the other methods.
  return {
    kind: "secondFactor",
    method,
    methods: secondFactors(signIn),
    ...(sent?.error ? { unsent: failed(sent.error) } : {}),
  };
}

const secondFactors = (signIn: EmailSignIn["signIn"]) =>
  SECOND_FACTORS.filter((method) =>
    signIn.supportedSecondFactors.some(({ strategy }) => strategy === method),
  );

async function continueSignIn(flow: EmailSignIn): Promise<EmailSignInResult> {
  const { status } = flow.signIn;
  if (status === "complete") return finish(flow, flow.signIn);
  const [method] = secondFactors(flow.signIn);
  if ((status === "needs_second_factor" || status === "needs_client_trust") && method) {
    return chooseSecondFactor(flow, method);
  }
  return { kind: "unsupported" };
}

async function continueSignUp(flow: EmailSignIn): Promise<EmailSignInResult> {
  const { signUp } = flow;
  if (signUp.status === "complete") return finish(flow, signUp);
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
  if (errorCode(sent.error) !== "form_identifier_not_found") return refused(flow, sent.error);
  const created = await flow.signUp.create({ emailAddress });
  return created.error ? refused(flow, created.error) : continueSignUp(flow);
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
  // The code was right and only the last step failed: a second use of it would be refused.
  const attempt = account === "new" ? flow.signUp : flow.signIn;
  if (attempt.status === "complete") return finish(flow, attempt);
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
  if (flow.signIn.status === "complete") return finish(flow, flow.signIn);
  const { mfa } = flow.signIn;
  const verify = {
    totp: mfa.verifyTOTP,
    phone_code: mfa.verifyPhoneCode,
    email_code: mfa.verifyEmailCode,
    backup_code: mfa.verifyBackupCode,
  }[method];
  const { error } = await verify({ code });
  if (error) return failed(error);
  return flow.signIn.status === "complete" ? finish(flow, flow.signIn) : { kind: "unsupported" };
}

export async function submitAccountDetails(
  flow: EmailSignIn,
  details: AccountDetails,
): Promise<EmailSignInResult> {
  const { error } = await flow.signUp.update(details);
  return error ? failed(error) : continueSignUp(flow);
}
