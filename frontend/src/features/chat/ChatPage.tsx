import { ActionIcon, Tooltip } from "@mantine/core";
import { useEffect, useRef, useState } from "react";
import { type Location, Navigate, useNavigate } from "react-router";

import { useAppearance } from "../../ui/Appearance";
import { BrowserDocument, BrowserFrame } from "../../ui/BrowserFrame";
import { icons } from "../../ui/icons";
import { useAccount } from "../auth/AccountGate";
import { chatSitePage } from "./links";

/** Keep LibreChat's conversation and draft mounted while Studio is showing another surface. */
export function ChatPage({ location }: { location: Location | null }) {
  const chatUrl = useAccount().data?.chatUrl;
  const navigate = useNavigate();
  const scheme = useAppearance().appearance.colourScheme;
  const [page, setPage] = useState<{ site: string; href: string; key: string }>();
  const explicit =
    location &&
    (location.pathname.replace(/\/$/, "") !== "/chat" || location.search || location.hash);
  if (chatUrl && location && (page?.site !== chatUrl || (explicit && page.key !== location.key))) {
    const framed = chatSitePage(chatUrl, location, true);
    framed.searchParams.set("theme", scheme === "auto" ? "system" : scheme);
    setPage({ site: chatUrl, href: framed.href, key: location.key });
  }
  const frame = useRef<HTMLIFrameElement>(null);
  const away = useRef(false);
  const [loaded, setLoaded] = useState<string>();
  const active = Boolean(location);
  const href = page?.href;

  // The identity provider refuses sign-in inside the frame.
  useEffect(() => {
    if (!active || !href) return;
    const back = () => {
      if (document.visibilityState !== "visible" || !away.current) return;
      away.current = false;
      setLoaded(undefined);
      frame.current?.contentWindow?.location.replace(href);
    };
    document.addEventListener("visibilitychange", back);
    window.addEventListener("focus", back);
    return () => {
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("focus", back);
    };
  }, [active, href]);

  if (location && !chatUrl) return <Navigate to="/images" replace />;
  if (!page || page.site !== chatUrl) return null;
  const background: Location | undefined = location?.state?.chatBackground;

  return (
    <BrowserFrame
      title="Chat"
      opened={active}
      keepMounted
      onClose={() => navigate(background ?? "/images", { replace: true, state: background?.state })}
      headerActions={
        <Tooltip label="Open Chat">
          <ActionIcon
            component="a"
            href={location ? chatSitePage(chatUrl, location).href : undefined}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Open Chat"
            variant="subtle"
            color="gray"
            onClick={() => {
              away.current = true;
            }}
          >
            <icons.external size={18} />
          </ActionIcon>
        </Tooltip>
      }
    >
      <BrowserDocument
        ref={frame}
        title="Chat"
        label="Chat"
        pending={loaded !== page.href}
        onLoad={() => setLoaded(page.href)}
        src={page.href}
        allow="clipboard-write; microphone"
      />
    </BrowserFrame>
  );
}
