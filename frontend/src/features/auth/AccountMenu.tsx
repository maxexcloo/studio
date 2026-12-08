import { Menu } from "@mantine/core";
import type { ReactNode } from "react";
import { useSignOut } from "studio-web";

import { iconSizes } from "../../theme";
import { icons } from "../../ui/icons";

/** The account heading, then workspace links and, with several accounts, the final Sign Out. */
export function AccountMenuContent({
  name,
  multi,
  children,
}: {
  name: string;
  multi: boolean;
  children?: ReactNode;
}) {
  // Signing out loads the sign-in page afresh, which leaves this account's cache behind.
  const signOut = useSignOut();
  return (
    <>
      <Menu.Label>{name}</Menu.Label>
      {children}
      {multi && (
        <>
          <Menu.Divider />
          <Menu.Item
            leftSection={<icons.signOut size={iconSizes.md} />}
            disabled={signOut.isPending}
            onClick={() => signOut.mutate()}
          >
            Sign Out
          </Menu.Item>
        </>
      )}
    </>
  );
}
