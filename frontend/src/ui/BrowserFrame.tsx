import {
  ActionIcon,
  Box,
  Group,
  Modal,
  Tooltip,
  VisuallyHidden,
  useMantineTheme,
} from "@mantine/core";
import { Search } from "lucide-react";
import { type ReactNode, useId, useMemo, useRef, useState } from "react";

import { ActionBarSurface } from "./ActionBar";
import { icons } from "./icons";
import { closeWhenTop } from "./popupClicks";
import { scrollToTop } from "./scrollTop";
import { SearchInput } from "./SearchInput";
import { usePhone } from "./usePhone";

import classes from "./BrowserFrame.module.css";

/**
 * A full-screen browser of another site's media (Browse Civitai, Browse Reddit). Its top bar holds
 * only its title, where it is (`where`), search with the view searches open in (`search.view`) and
 * Close, and tapping its bare stretches scrolls the page to its top (`scrollToTop`). Refresh floats
 * at the content's bottom left and the page's actions (`actions`) at its bottom right. The content
 * keeps `--studio-browser-room` free at its end, so they never cover what can't be scrolled past
 * them.
 */
export function BrowserFrame({
  title,
  where,
  search,
  actions,
  onRefresh,
  refreshing = false,
  busy = false,
  onClose,
  children,
}: {
  title: string;
  where?: ReactNode;
  search?: {
    label: string;
    value: string;
    onChange: (value: string) => void;
    /** Enter runs the search, where typing alone doesn't. */
    onSubmit?: () => void;
    view?: ReactNode;
  };
  actions?: ReactNode;
  onRefresh: () => void;
  refreshing?: boolean;
  /** Work that closing would lose is running, so the frame stays open. */
  busy?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const id = useId();
  const phone = usePhone();
  const [searching, setSearching] = useState(false);
  const motion = useMantineTheme().other.motionDuration as number;
  const header = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  // The room the floating controls need: the taller one and its margin each side.
  const [rooms, setRooms] = useState<Record<string, number>>({});
  const room = Math.max(0, ...Object.values(rooms));
  const [measureRefresh, measureActions] = useMemo(
    () =>
      ["refresh", "actions"].map((key) => (element: HTMLElement | null) => {
        if (!element) return;
        const observer = new ResizeObserver(() => {
          const height =
            element.offsetHeight + 2 * parseFloat(getComputedStyle(element).marginBottom);
          setRooms((last) => (last[key] === height ? last : { ...last, [key]: height }));
        });
        observer.observe(element);
        return () => {
          observer.disconnect();
          setRooms(({ [key]: _, ...rest }) => rest);
        };
      }),
    [],
  );
  const field = search && (
    <Box
      component="form"
      role="search"
      flex={1}
      miw={0}
      maw={phone ? undefined : 320}
      onSubmit={(event) => {
        event.preventDefault();
        search.onSubmit?.();
        setSearching(false);
      }}
    >
      <SearchInput
        aria-label={search.label}
        placeholder={search.label}
        enterKeyHint="search"
        autoFocus={searching}
        value={search.value}
        onChange={(event) => search.onChange(event.currentTarget.value)}
        onClear={() => search.onChange("")}
        onClose={phone ? () => setSearching(false) : undefined}
        data-mantine-stop-propagation
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          event.stopPropagation();
          if (phone) setSearching(false);
          else event.currentTarget.blur();
        }}
      />
    </Box>
  );
  return (
    <Modal.Root
      id={id}
      opened
      fullScreen
      onClose={closeWhenTop(id, onClose)}
      closeOnEscape={!busy}
      classNames={{ header: classes.header, content: classes.content, body: classes.body }}
    >
      <Modal.Overlay />
      <Modal.Content
        onClick={(event) => {
          const target = event.target as Element;
          const bar = header.current;
          if (!bar || !body.current) return;
          // The safe-area padding belongs to the dialog, above the header.
          const topInset =
            target === event.currentTarget && event.clientY < bar.getBoundingClientRect().top;
          if (
            (topInset || bar.contains(target)) &&
            !target.closest("a, button, form, input, label, [role=combobox]")
          )
            scrollToTop(body.current, motion > 0);
        }}
      >
        <Modal.Header ref={header}>
          <Modal.Title className={classes.title}>
            {phone ? <VisuallyHidden>{title}</VisuallyHidden> : title}
          </Modal.Title>
          {phone && searching ? (
            <>
              {field}
              {search?.view}
            </>
          ) : (
            <>
              <Group gap="xs" wrap="nowrap" flex={1} miw={0}>
                {where}
              </Group>
              {search &&
                (phone ? (
                  <Tooltip label={search.label}>
                    <ActionIcon
                      variant={search.value ? "light" : "subtle"}
                      color={search.value ? undefined : "gray"}
                      aria-label={search.label}
                      onClick={() => setSearching(true)}
                    >
                      <Search size={18} />
                    </ActionIcon>
                  </Tooltip>
                ) : (
                  <Group gap={4} wrap="nowrap" flex={1} miw={0} maw={360} justify="flex-end">
                    {field}
                    {search.view}
                  </Group>
                ))}
            </>
          )}
          <Modal.CloseButton disabled={busy} aria-label="Close" ms={0} />
        </Modal.Header>
        <Modal.Body ref={body} style={{ ["--studio-browser-room" as string]: `${room}px` }}>
          {children}
          <ActionBarSurface ref={measureRefresh} aria-label="Refresh" className={classes.refresh}>
            <Tooltip label="Refresh">
              <ActionIcon
                variant="subtle"
                color="gray"
                aria-label="Refresh"
                disabled={refreshing}
                onClick={onRefresh}
              >
                <icons.refresh size={18} />
              </ActionIcon>
            </Tooltip>
          </ActionBarSurface>
          {actions && (
            <ActionBarSurface
              ref={measureActions}
              aria-label={`${title} Actions`}
              className={classes.actions}
            >
              {actions}
            </ActionBarSurface>
          )}
        </Modal.Body>
      </Modal.Content>
    </Modal.Root>
  );
}
