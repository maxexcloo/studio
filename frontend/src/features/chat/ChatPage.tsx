import { type CSSProperties, useEffect, useState } from "react";
import { Navigate } from "react-router";

import { useAppearance } from "../../ui/Appearance";
import { useKeyboard } from "../../ui/useKeyboard";
import { usePhone } from "../../ui/usePhone";
import { backFromChat, useChatPage } from "./links";

import classes from "./ChatPage.module.css";

/**
 * The deployment's chat site (LibreChat) framed edge to edge below the header, at the path after
 * `/chat`; the header's ⋯ menu offers Open Chat for the same page in its own tab.
 */
export function ChatPage() {
  const page = useChatPage();
  const scheme = useAppearance().appearance.colourScheme;
  const phone = usePhone();
  const keyboard = useKeyboard(phone);
  const [opened, setOpened] = useState(0);
  useEffect(() => {
    const back = () => {
      if (document.visibilityState === "visible" && backFromChat()) setOpened((count) => count + 1);
    };
    document.addEventListener("visibilitychange", back);
    window.addEventListener("focus", back);
    return () => {
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("focus", back);
    };
  }, []);
  if (!page) return <Navigate to="/images" replace />;
  const framed = new URL(page);
  framed.searchParams.set("theme", scheme === "auto" ? "system" : scheme);
  return (
    <iframe
      key={opened}
      title="Chat"
      src={framed.href}
      allow="clipboard-write; microphone"
      className={classes.frame}
      style={
        {
          "--chat-keyboard": `${keyboard.inset}px`,
          "--chat-keyboard-top": `${keyboard.top}px`,
        } as CSSProperties
      }
    />
  );
}
