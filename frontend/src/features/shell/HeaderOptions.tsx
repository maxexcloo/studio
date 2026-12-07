import { ActionIcon, Button, Menu, Modal, Stack, Text } from "@mantine/core";
import { useId, useState } from "react";
import { Link, useLocation } from "react-router";

import { menuWidth } from "../../theme";
import { DialogFooter } from "../../ui/ConfirmDialog";
import { icons } from "../../ui/icons";
import { closeWhenTop } from "../../ui/popupClicks";
import { PopupTooltip } from "../../ui/PopupTooltip";
import { usePhone } from "../../ui/usePhone";
import { useAccount, useMultiUser } from "../auth/AccountGate";
import { AccountMenuContent } from "../auth/AccountMenu";
import { preloadSettings } from "../settings/lazySettings";

export function HeaderOptions() {
  const location = useLocation();
  const { data } = useAccount();
  const phone = usePhone();
  const installId = useId();
  const [install, setInstall] = useState(false);
  const canShowInstall = phone && document.documentElement.dataset.standalone === undefined;
  const closeInstall = () => setInstall(false);
  const multi = useMultiUser();
  const name = multi ? data?.name || "Your Account" : "Single-User Development";
  return (
    <>
      <Menu position="bottom-end" width={menuWidth} onOpen={preloadSettings}>
        <PopupTooltip label="Actions">
          <Menu.Target>
            <ActionIcon aria-label="Actions" variant="subtle" color="gray">
              <icons.more size={20} />
            </ActionIcon>
          </Menu.Target>
        </PopupTooltip>
        <Menu.Dropdown>
          <AccountMenuContent name={name} multi={multi}>
            {canShowInstall && (
              <Menu.Item
                leftSection={<icons.download size={16} />}
                onClick={() => setInstall(true)}
              >
                Install Studio
              </Menu.Item>
            )}
            {/* Wider screens open Appearance from its header icon. */}
            {phone && (
              <Menu.Item
                component={Link}
                to="/settings#appearance"
                state={{ backgroundLocation: location }}
                leftSection={<icons.appearance size={16} />}
              >
                Appearance
              </Menu.Item>
            )}
            <Menu.Item
              component={Link}
              to="/settings"
              state={{ backgroundLocation: location }}
              leftSection={<icons.settings size={16} />}
            >
              Settings
            </Menu.Item>
          </AccountMenuContent>
        </Menu.Dropdown>
      </Menu>
      <Modal
        id={installId}
        opened={install && canShowInstall}
        title="Install Studio"
        onClose={closeWhenTop(installId, closeInstall)}
      >
        <Stack>
          <Text size="sm">
            Open your browser's Share or More menu and choose Add to Home Screen or Install. If
            offered, turn on Open as Web App.
          </Text>
          <DialogFooter>
            <Button onClick={closeInstall}>Done</Button>
          </DialogFooter>
        </Stack>
      </Modal>
    </>
  );
}
