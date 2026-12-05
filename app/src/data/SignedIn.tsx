// Shows the app once Studio knows the account, and sign-in when it does not. The plugins the
// account has enabled load once, beside the core screens.
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect } from "react";
import { StyleSheet, View } from "react-native";
import { catalogue, loadRegistry, queries, StudioError, useSignIn } from "studio-web";

import { colours } from "@/theme";
import { Empty } from "@/ui/Empty";

import { sync } from "./studio";

export function SignedIn({ children }: { children: ReactNode }) {
  const me = useQuery(queries.me());
  const signIn = useSignIn();
  const plugins = me.data?.enabledPlugins;
  useEffect(() => {
    if (plugins) void loadRegistry(catalogue, plugins).then(sync.setRegistry);
  }, [plugins]);

  if (me.data) return children;
  const signedOut = me.error instanceof StudioError && me.error.status === 401;
  return (
    <View style={styles.page}>
      {me.isPending ? null : signedOut ? (
        <Empty
          action={{ key: "sign-in", onPress: () => signIn.mutate(), title: "Sign In" }}
          icon="person"
          title={signIn.isError ? "Could not sign in. Try again." : "Sign in to Studio."}
        />
      ) : (
        <Empty
          action={{ key: "retry", onPress: () => void me.refetch(), title: "Retry" }}
          failed
          title="Studio is unreachable."
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  page: { backgroundColor: colours.background, flex: 1, justifyContent: "center" },
});
