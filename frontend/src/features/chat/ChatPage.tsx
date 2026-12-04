import { ActionIcon, Tooltip } from "@mantine/core";
import { useEffect, useRef, useState } from "react";
import { type Location, Navigate, useNavigate } from "react-router";

import { useAppearance } from "../../ui/Appearance";
import { BrowserDocument, BrowserFrame } from "../../ui/BrowserFrame";
import { icons } from "../../ui/icons";
import { useAccount } from "../auth/AccountGate";
import { chatConversationPath, chatSitePage } from "./links";

type ChatPageAddress = { site: string; href: string; externalHref: string; key: string };

/** Keep LibreChat's conversation and draft mounted while Studio is showing another surface. */
export function ChatPage({
  location,
  background,
}: {
  location: Location | null;
  background: Location | null | undefined;
}) {
  const chatUrl = useAccount().data?.chatUrl;
  const navigate = useNavigate();
  const scheme = useAppearance().appearance.colourScheme;
  const [page, setPage] = useState<ChatPageAddress>();
  const explicit =
    location &&
    (location.pathname.replace(/\/$/, "") !== "/chat" || location.search || location.hash);
  if (chatUrl && location && (page?.site !== chatUrl || (explicit && page.key !== location.key))) {
    const framed = chatSitePage(chatUrl, location, true);
    framed.searchParams.set("theme", scheme === "auto" ? "system" : scheme);
    setPage({
      site: chatUrl,
      href: framed.href,
      externalHref: chatSitePage(chatUrl, location).href,
      key: location.key,
    });
  }
  const frame = useRef<HTMLIFrameElement>(null);
  const [loaded, setLoaded] = useState<string>();
  const [current, setCurrent] = useState<{ page: ChatPageAddress; path: string }>();
  const active = Boolean(location);

  useEffect(() => {
    if (!page) return;
    const site = new URL(page.site);
    const base = site.pathname.replace(/\/+$/, "");
    const receive = ({ data, origin, source }: MessageEvent) => {
      if (
        origin !== site.origin ||
        source !== frame.current?.contentWindow ||
        data?.type !== "studio:chat:page" ||
        typeof data.path !== "string" ||
        !data.path.startsWith(base)
      )
        return;
      const path = data.path.slice(base.length);
      if (
        path === "/" ||
        path === "/c/new" ||
        (path.startsWith("/c/") && chatConversationPath(path.slice(3)))
      ) {
        setCurrent({ page, path: data.path });
      } else {
        setCurrent(undefined);
      }
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [page]);

  if (location && !chatUrl) return <Navigate to="/images" replace />;
  if (!page || page.site !== chatUrl) return null;
  const framed = new URL(page.href);
  const open = new URL(page.externalHref);
  if (current?.page === page && current.path !== open.pathname) {
    open.pathname = current.path;
    open.search = "";
    open.hash = "";
  }
  const reload = () => {
    if (current?.page === page && current.path !== framed.pathname) {
      framed.pathname = current.path;
      framed.search = new URLSearchParams({
        theme: scheme === "auto" ? "system" : scheme,
      }).toString();
      framed.hash = "";
    }
    setLoaded(undefined);
    frame.current?.contentWindow?.location.replace(framed.href);
  };

  return (
    <BrowserFrame
      title="Chat"
      opened={active}
      keepMounted
      onClose={() => navigate(background ?? "/images", { replace: true, state: background?.state })}
      headerActions={
        <>
          <Tooltip label="Reload Chat">
            <ActionIcon
              aria-label="Reload Chat"
              variant="subtle"
              color="gray"
              onClick={reload}
              disabled={loaded !== page.href}
            >
              <icons.refresh size={18} />
            </ActionIcon>
          </Tooltip>
          <Tooltip label="Open Chat">
            <ActionIcon
              component="a"
              href={open.href}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Open Chat"
              variant="subtle"
              color="gray"
            >
              <icons.external size={18} />
            </ActionIcon>
          </Tooltip>
        </>
      }
    >
      <BrowserDocument
        ref={frame}
        title="Chat"
        label="Chat"
        pending={loaded !== page.href}
        onLoad={() => {
          setLoaded(page.href);
          setCurrent(undefined);
          frame.current?.contentWindow?.postMessage(
            { type: "studio:chat:identify" },
            framed.origin,
          );
        }}
        src={page.href}
        allow="clipboard-write; microphone"
      />
    </BrowserFrame>
  );
}
