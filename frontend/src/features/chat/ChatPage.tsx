import { Button, Group } from "@mantine/core";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import { Navigate, useLocation } from "react-router";

import { useAppearance } from "../../ui/Appearance";
import { icons } from "../../ui/icons";
import { useKeyboard } from "../../ui/useKeyboard";
import { usePhone } from "../../ui/usePhone";
import { useAccount } from "../auth/AccountGate";

import classes from "./ChatPage.module.css";

/**
 * The deployment's chat site (LibreChat) framed below the header, at the path after `/chat`. A
 * signed-out frame can't sign in (the identity provider refuses frames) and can't be detected, so
 * Open Chat always offers the same page in its own tab, and the frame reloads on return.
 */
export function ChatPage() {
  const chatUrl = useAccount().data?.chatUrl;
  const { pathname, search } = useLocation();
  const scheme = useAppearance().appearance.colourScheme;
  const phone = usePhone();
  const keyboard = useKeyboard(phone);
  const [opened, setOpened] = useState(0);
  const away = useRef(false);
  useEffect(() => {
    const back = () => {
      if (!away.current || document.visibilityState !== "visible") return;
      away.current = false;
      setOpened((count) => count + 1);
    };
    document.addEventListener("visibilitychange", back);
    window.addEventListener("focus", back);
    return () => {
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("focus", back);
    };
  }, []);
  if (!chatUrl) return <Navigate to="/images" replace />;
  const page = new URL(chatUrl);
  page.pathname = `${page.pathname.replace(/\/+$/, "")}${pathname.slice("/chat".length)}`;
  page.search = search;
  const framed = new URL(page);
  framed.searchParams.set("theme", scheme === "auto" ? "system" : scheme);
  return (
    <div
      className={classes.page}
      style={{ "--chat-keyboard": `${keyboard.inset}px` } as CSSProperties}
    >
      <Group justify="flex-end">
        <Button
          component="a"
          href={page.href}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => {
            away.current = true;
          }}
          variant="subtle"
          size="xs"
          rightSection={<icons.external size={12} aria-hidden />}
        >
          Open Chat
        </Button>
      </Group>
      <iframe
        key={opened}
        title="Chat"
        src={framed.href}
        allow="clipboard-write; microphone"
        className={classes.frame}
      />
    </div>
  );
}
