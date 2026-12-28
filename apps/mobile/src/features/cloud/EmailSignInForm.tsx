import { useClerk, useSignIn, useSignUp } from "@clerk/expo";
import {
  chooseSecondFactor,
  type EmailSignIn,
  type EmailSignInFailure,
  type EmailSignInResult,
  type EmailSignInStep,
  resendEmailCode,
  type SecondFactor,
  startEmailSignIn,
  submitAccountDetails,
  submitEmailCode,
  submitSecondFactor,
} from "@t3tools/client-runtime/emailSignIn";
import { useGT } from "gt-react-native";
import { type ComponentProps, type ReactNode, useState } from "react";
import { View } from "react-native";

import {
  AppText as Text,
  AppTextInput,
  PLAIN_INPUT_CLASS_NAME,
  PLAIN_INPUT_LINE_STYLE,
} from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { ListSection } from "../../components/ui/ListSection";
import { ListToggleRow } from "../../components/ui/ListToggleRow";
import { Notice } from "../../components/ui/Notice";
import { SheetFormScrollView } from "../../components/ui/SheetFormScrollView";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";

// The account belongs to T3 Connect, so these are its terms and not those of a fork's own site.
const TERMS_URL = "https://t3.codes/terms-of-service";
const PRIVACY_URL = "https://t3.codes/privacy-policy";

type Shown = { readonly kind: "email" } | Exclude<EmailSignInStep, { readonly kind: "done" }>;

/**
 * T3 Connect sign-in for a fork. Clerk's own screen would also offer providers and passkeys, which
 * need upstream's app identity to finish. A finished sign-in shows in Clerk's auth store.
 */
export function EmailSignInForm(props: { readonly onClose: () => void }) {
  const gt = useGT();
  const clerk = useClerk();
  const { signIn } = useSignIn();
  const { signUp } = useSignUp();
  // Kept for the whole sign-in: the hooks move on to an empty one once Clerk has a session.
  const [started, setStarted] = useState<EmailSignIn | null>(null);
  const flow = started ?? {
    signIn,
    signUp,
    hasSession: () => Boolean(clerk.session),
    openExistingSession: async () => {
      // The form shows only while this app knows of no session, so it has to ask.
      // oxlint-disable-next-line t3code/no-rpc-permission-bypass -- Clerk's client, not an environment RPC client
      const client = await clerk.client?.reload();
      const session = client?.lastActiveSessionId ?? client?.signedInSessions[0]?.id;
      if (session) await clerk.setActive({ session });
    },
  };
  const [shown, setShown] = useState<Shown>({ kind: "email" });
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [resent, setResent] = useState(false);
  const address = email.trim();

  const unsupported = gt`This account needs a sign-in step that this app can’t show. Try the desktop app instead.`;
  const failureText = (failure: EmailSignInFailure) =>
    failure.kind === "unsupported"
      ? unsupported
      : (failure.message ?? gt`Could not sign in. Check your connection and try again.`);
  const run = async (attempt: Promise<EmailSignInResult>, resend = false) => {
    setBusy(true);
    setError("");
    setResent(false);
    const failure = { kind: "error", message: undefined } as const;
    const result = await attempt.catch(() => failure);
    // Stays busy once signed in, until the account sheet closes.
    if (result.kind === "done") return;
    setBusy(false);
    if (result.kind === "error") {
      setError(failureText(result));
      return;
    }
    if (result.kind === "secondFactor" && result.unsent) {
      setError(failureText(result.unsent));
    } else {
      setResent(resend);
    }
    setCode("");
    setShown(result);
  };
  const startOver = () => {
    setCode("");
    setError("");
    setResent(false);
    setStarted(null);
    setShown({ kind: "email" });
  };

  const input = (field: ComponentProps<typeof AppTextInput>, submit: () => void) => (
    <ListSection>
      <View className="min-h-14 justify-center px-4 py-3">
        <AppTextInput
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          autoFocus
          editable={!busy}
          returnKeyType="done"
          onSubmitEditing={submit}
          className={PLAIN_INPUT_CLASS_NAME}
          style={PLAIN_INPUT_LINE_STYLE}
          {...field}
        />
      </View>
    </ListSection>
  );
  const codeInput = (submit: () => void, letters = false) =>
    input(
      {
        accessibilityLabel: gt`Verification code`,
        placeholder: gt`Verification code`,
        value: code,
        onChangeText: setCode,
        keyboardType: letters ? "default" : "number-pad",
        autoComplete: letters ? "off" : "one-time-code",
        textContentType: letters ? "none" : "oneTimeCode",
      },
      submit,
    );
  const page = (description: string, body: ReactNode, submit: () => void, ready: boolean) => (
    <>
      <Text className="text-foreground-muted">{description}</Text>
      {body}
      {error ? <ErrorBanner message={error} /> : null}
      {resent ? <Notice message={gt`We sent a new code.`} /> : null}
      <Button
        label={gt`Continue`}
        tone="primary"
        fullWidth
        loading={busy}
        disabled={!ready}
        onPress={submit}
      />
    </>
  );
  const link = (label: string, onPress: () => void) => (
    <Button key={label} label={label} tone="text" disabled={busy} onPress={onPress} />
  );
  const changeEmail = link(gt`Use a different email`, startOver);

  const content = () => {
    switch (shown.kind) {
      case "email": {
        const submit = () => {
          if (!address || busy) return;
          setStarted(flow);
          void run(startEmailSignIn(flow, address));
        };
        return page(
          gt`We’ll email you a code. If you have no account yet, you can create one next.`,
          input(
            {
              accessibilityLabel: gt`Email address`,
              placeholder: gt`Email address`,
              value: email,
              onChangeText: setEmail,
              keyboardType: "email-address",
              autoComplete: "email",
              textContentType: "emailAddress",
            },
            submit,
          ),
          submit,
          address !== "",
        );
      }
      case "code": {
        const { account } = shown;
        const submit = () => {
          if (code.trim() && !busy) void run(submitEmailCode(flow, account, code.trim()));
        };
        return (
          <>
            {page(
              gt`Enter the code we sent to ${{ email: address }}.`,
              codeInput(submit),
              submit,
              code.trim() !== "",
            )}
            <View className="items-center">
              {link(
                gt`Send a new code`,
                () => void run(resendEmailCode(flow, account, address), true),
              )}
              {changeEmail}
            </View>
          </>
        );
      }
      case "secondFactor": {
        const { method, methods } = shown;
        const submit = () => {
          if (code.trim() && !busy) void run(submitSecondFactor(flow, method, code.trim()));
        };
        const description = {
          totp: gt`Enter the code from your authenticator app.`,
          phone_code: gt`Enter the code we sent to your phone.`,
          email_code: gt`Enter the code we sent to ${{ email: address }}.`,
          backup_code: gt`Enter one of your backup codes.`,
        } satisfies Record<SecondFactor, string>;
        const choose = {
          totp: gt`Use your authenticator app`,
          phone_code: gt`Get a code by text message`,
          email_code: gt`Get a code by email`,
          backup_code: gt`Use a backup code`,
        } satisfies Record<SecondFactor, string>;
        return (
          <>
            {page(
              description[method],
              codeInput(submit, method === "backup_code"),
              submit,
              code.trim() !== "",
            )}
            <View className="items-center">
              {method === "phone_code" || method === "email_code"
                ? link(gt`Send a new code`, () => void run(chooseSecondFactor(flow, method), true))
                : null}
              {methods
                .filter((other) => other !== method)
                .map((other) =>
                  link(choose[other], () => void run(chooseSecondFactor(flow, other))),
                )}
              {changeEmail}
            </View>
          </>
        );
      }
      case "details": {
        const { needsPassword, needsTerms } = shown;
        const ready = (accepted || !needsTerms) && (password !== "" || !needsPassword);
        const submit = () => {
          if (!ready || busy) return;
          void run(
            submitAccountDetails(flow, {
              ...(needsTerms ? { legalAccepted: true } : {}),
              ...(needsPassword ? { password } : {}),
            }),
          );
        };
        return (
          <>
            {page(
              gt`There is no account for ${{ email: address }} yet. Create one to continue.`,
              <>
                {needsPassword
                  ? input(
                      {
                        accessibilityLabel: gt`Password`,
                        placeholder: gt`Password`,
                        value: password,
                        onChangeText: setPassword,
                        secureTextEntry: true,
                        autoComplete: "new-password",
                        textContentType: "newPassword",
                      },
                      submit,
                    )
                  : null}
                {needsTerms ? (
                  <ListSection>
                    <ListToggleRow
                      label={gt`I accept the Terms of Service and Privacy Policy`}
                      value={accepted}
                      onValueChange={setAccepted}
                      disabled={busy}
                    />
                  </ListSection>
                ) : null}
              </>,
              submit,
              ready,
            )}
            <View className="items-center">
              {link(gt`Terms of Service`, () => void tryOpenExternalUrl(TERMS_URL))}
              {link(gt`Privacy Policy`, () => void tryOpenExternalUrl(PRIVACY_URL))}
              {changeEmail}
            </View>
          </>
        );
      }
      case "unsupported":
        return (
          <>
            <ErrorBanner message={unsupported} />
            <View className="items-center">{changeEmail}</View>
          </>
        );
    }
  };

  return (
    <>
      <SheetHeader
        presentation="inline"
        title={gt`Sign in to ${{ product: "T3 Connect" }}`}
        onClose={props.onClose}
      />
      <SheetFormScrollView key={shown.kind}>{content()}</SheetFormScrollView>
    </>
  );
}
