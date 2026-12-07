import { Menu } from "@mantine/core";
import type { ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { useSignOut } from "studio-web";

import { iconSizes } from "../../theme";
import { icons } from "../../ui/icons";

/** The account heading and Account (multi-user), then workspace links and the final Sign Out action. */
export function AccountMenuContent({
  name,
  multi,
  children,
}: {
  name: string;
  multi: boolean;
  children?: ReactNode;
}) {
  const location = useLocation();
  // Signing out loads the sign-in page afresh, which leaves this account's cache behind.
  const signOut = useSignOut();
  return (
    <>
      <Menu.Label>{name}</Menu.Label>
      {multi && (
        <Menu.Item
          component={Link}
          to="/settings#account"
          state={{ backgroundLocation: location }}
          leftSection={<icons.account size={iconSizes.md} />}
        >
          Account
        </Menu.Item>
      )}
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
