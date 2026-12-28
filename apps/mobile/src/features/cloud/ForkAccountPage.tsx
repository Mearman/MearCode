import { useClerk, useUser } from "@clerk/expo";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { Button } from "../../components/ui/Button";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { useSheetContentBottomInset } from "../../components/ui/useBarInset";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { T3ConnectProfilePage } from "./T3ConnectProfilePage";

// The account service's own page, where a browser can finish every method.
const ACCOUNT_URL = "https://accounts.t3.codes/user";

/**
 * The signed-in T3 Connect account in a fork. Clerk's own profile would also offer to connect a
 * provider and to add a passkey, which need upstream's app identity to finish.
 */
export function ForkAccountPage(props: { readonly onClose: () => void }) {
  const gt = useGT();
  const clerk = useClerk();
  const { user } = useUser();
  const paddingBottom = useSheetContentBottomInset();
  const [signingOut, setSigningOut] = useState(false);
  const [failed, setFailed] = useState(false);

  const signOut = async () => {
    setSigningOut(true);
    setFailed(false);
    try {
      // The sheet closes once Clerk's auth store reports the sign-out.
      await clerk.signOut();
    } catch {
      setSigningOut(false);
      setFailed(true);
    }
  };

  return (
    <>
      <SheetHeader
        presentation="inline"
        title="T3 Connect"
        subtitle={user?.primaryEmailAddress?.emailAddress}
        onClose={props.onClose}
      />
      <T3ConnectProfilePage />
      <View className="items-center gap-2 px-5 pt-3" style={{ paddingBottom }}>
        {failed ? <ErrorBanner message={gt`Could not sign out. Try again.`} /> : null}
        <Button
          label={gt`Manage account in browser`}
          fullWidth
          onPress={() => void tryOpenExternalUrl(ACCOUNT_URL)}
        />
        <Button
          label={gt`Sign out`}
          tone="text"
          loading={signingOut}
          onPress={() => void signOut()}
        />
      </View>
    </>
  );
}
