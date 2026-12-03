import { ActionIcon, Button, Menu, Modal, Stack, Text } from "@mantine/core";
import { useId, useState } from "react";
import { Link, useLocation } from "react-router";

import { menuWidth } from "../../theme";
import { DialogFooter } from "../../ui/ConfirmDialog";
import { icons } from "../../ui/icons";
import { closeWhenTop } from "../../ui/popupClicks";
import { PopupTooltip } from "../../ui/PopupTooltip";
import { usePhone } from "../../ui/usePhone";
import { useAccount } from "../auth/AccountGate";
import { AccountMenuContent } from "../auth/AccountMenu";
import { leaveForChat, useChatPage } from "../chat/links";

export function HeaderOptions() {
  const location = useLocation();
  const { data } = useAccount();
  const phone = usePhone();
  const chatPage = useChatPage();
  const installId = useId();
  const [install, setInstall] = useState(false);
  const canShowInstall = phone && document.documentElement.dataset.standalone === undefined;
  const closeInstall = () => setInstall(false);
  const multi = data?.mode === "multi-user";
  const name = multi ? data.account?.username || "Your Account" : "Single-User Development";
  return (
    <>
      <Menu position="bottom-end" width={menuWidth}>
        <PopupTooltip label="Actions">
          <Menu.Target>
            <ActionIcon aria-label="Actions" variant="subtle" color="gray">
              <icons.more size={20} />
            </ActionIcon>
          </Menu.Target>
        </PopupTooltip>
        <Menu.Dropdown>
          {chatPage && (
            <>
              <Menu.Item
                component="a"
                href={chatPage.href}
                target="_blank"
                rel="noopener noreferrer"
                onClick={leaveForChat}
                leftSection={<icons.external size={16} />}
              >
                Open Chat
              </Menu.Item>
              <Menu.Divider />
            </>
          )}
          <AccountMenuContent name={name} multi={multi}>
            {canShowInstall && (
              <Menu.Item
                leftSection={<icons.download size={16} />}
                onClick={() => setInstall(true)}
              >
                Install Studio
              </Menu.Item>
            )}
            {/* Wider screens open Library from its header icon. */}
            {phone && (
              <Menu.Item
                component={Link}
                to="/library"
                state={{ backgroundLocation: location }}
                leftSection={<icons.library size={16} />}
              >
                Library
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
