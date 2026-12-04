import { type CSSProperties, useEffect, useState } from "react";
import { type Location, Navigate } from "react-router";

import { useAppearance } from "../../ui/Appearance";
import { useKeyboard } from "../../ui/useKeyboard";
import { usePhone } from "../../ui/usePhone";
import { useAccount } from "../auth/AccountGate";
import { backFromChat, chatSitePage, isChatPath } from "./links";

import classes from "./ChatPage.module.css";

/**
 * The deployment's chat site (LibreChat) framed edge to edge below the header, at the path after
 * `/chat`; the header's ⋯ menu offers Open Chat for the same page in its own tab.
 */
export function ChatPage({ location }: { location: Location }) {
  const chatUrl = useAccount().data?.chatUrl;
  const active = isChatPath(location.pathname);
  const { key, pathname, search, hash } = location;
  const explicit = pathname.replace(/\/$/, "") !== "/chat" || search || hash;
  const scheme = useAppearance().appearance.colourScheme;
  const [page, setPage] = useState<{ site: string; href: string; key: string }>();
  // Only set the frame URL when opening a page. Changing it reloads the current conversation.
  if (chatUrl && active && (page?.site !== chatUrl || (explicit && page.key !== key))) {
    const framed = chatSitePage(chatUrl, location, true);
    framed.searchParams.set("theme", scheme === "auto" ? "system" : scheme);
    setPage({ site: chatUrl, href: framed.href, key });
  }
  const phone = usePhone();
  const keyboard = useKeyboard(active && phone);
  const [opened, setOpened] = useState(0);
  useEffect(() => {
    if (!active) return;
    const back = () => {
      if (document.visibilityState === "visible" && backFromChat()) setOpened((count) => count + 1);
    };
    document.addEventListener("visibilitychange", back);
    window.addEventListener("focus", back);
    return () => {
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("focus", back);
    };
  }, [active]);
  if (active && !chatUrl) return <Navigate to="/images" replace />;
  if (!page || page.site !== chatUrl) return null;
  return (
    <iframe
      key={`${page.key}:${opened}`}
      hidden={!active}
      title="Chat"
      src={page.href}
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
