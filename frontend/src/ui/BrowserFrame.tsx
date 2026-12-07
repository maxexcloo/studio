import {
  ActionIcon,
  Box,
  Button,
  FocusTrap,
  Group,
  Modal,
  Tooltip,
  VisuallyHidden,
  useMantineTheme,
} from "@mantine/core";
import { ChevronLeft, ChevronRight, Home, Search } from "lucide-react";
import {
  type ComponentPropsWithRef,
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";

import { ActionBarSurface } from "./ActionBar";
import { icons } from "./icons";
import { LoadingState } from "./LoadingState";
import { closeWhenTop, layerAbove } from "./popupClicks";
import { scrollToTop } from "./scrollTop";
import { SearchInput } from "./SearchInput";
import { useKeyboard } from "./useKeyboard";
import { usePhone } from "./usePhone";

import classes from "./BrowserFrame.module.css";

/** The full-screen shell for browsing a site, with tap-to-top and room for its floating actions. */
export function BrowserFrame({
  title,
  opened = true,
  keepMounted = false,
  where,
  onBack,
  onForward,
  onHome,
  history = false,
  onClearanceChange,
  search,
  headerActions,
  actions,
  onRefresh,
  refreshing = false,
  busy = false,
  onClose,
  children,
}: {
  title: string;
  opened?: boolean;
  keepMounted?: boolean;
  where?: ReactNode;
  onBack?: () => void;
  onForward?: () => void;
  onHome?: () => void;
  history?: boolean;
  onClearanceChange?: (room: number) => void;
  search?: {
    label: string;
    value: string;
    onChange: (value: string) => void;
    provider: { label: string; onSearch: () => void; submitOnEnter?: boolean };
  };
  headerActions?: ReactNode;
  actions?: ReactNode;
  onRefresh?: () => void;
  refreshing?: boolean;
  /** Work that closing would lose is running, so the frame stays open. */
  busy?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const id = useId();
  const phone = usePhone();
  const [searching, setSearching] = useState<string>();
  const searchOpen = phone && Boolean(search && search.label === searching);
  const motion = useMantineTheme().other.motionDuration as number;
  const header = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const keyboard = useKeyboard(opened && phone);
  const focused = document.activeElement;
  const typing =
    (focused?.matches("input") && header.current?.contains(focused)) ||
    (focused?.matches("iframe") && body.current?.contains(focused));
  // The room the floating controls need: the taller one and its margin each side.
  const [rooms, setRooms] = useState<Record<string, { height: number; width: number }>>({});
  const room = Math.max(0, ...Object.values(rooms).map(({ height }) => height));
  useEffect(() => onClearanceChange?.(room), [onClearanceChange, room]);
  const [measureNavigation, measureActions] = useMemo(
    () =>
      ["navigation", "actions"].map((key) => (element: HTMLElement | null) => {
        if (!element) return;
        const measure = () => {
          const height =
            element.offsetHeight + 2 * parseFloat(getComputedStyle(element).marginBottom);
          const width = element.offsetWidth;
          setRooms((last) =>
            last[key]?.height === height && last[key]?.width === width
              ? last
              : { ...last, [key]: { height, width } },
          );
        };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(element);
        return () => {
          observer.disconnect();
          setRooms(({ [key]: _, ...rest }) => rest);
        };
      }),
    [],
  );
  const submit = () => {
    if (!search?.value.trim()) return;
    search.provider.onSearch();
    setSearching(undefined);
  };
  const field = search && (
    <Box
      component="form"
      role="search"
      flex={1}
      miw={0}
      maw={phone ? undefined : 360}
      onSubmit={(event) => {
        event.preventDefault();
        if (search.provider.submitOnEnter) submit();
        else if (phone) setSearching(undefined);
        else header.current?.querySelector("input")?.blur();
      }}
    >
      <SearchInput
        aria-label={search.label}
        placeholder={search.label}
        enterKeyHint={search.provider.submitOnEnter ? "search" : "done"}
        autoFocus={searchOpen}
        value={search.value}
        onChange={(event) => search.onChange(event.currentTarget.value)}
        onClear={() => search.onChange("")}
        onClose={phone ? () => setSearching(undefined) : undefined}
        // A search the field itself submits needs no button; one that filters as it types offers it.
        rightSectionWidth={search.value.trim() && !search.provider.submitOnEnter ? 132 : undefined}
        endAction={
          search.value.trim() &&
          !search.provider.submitOnEnter && (
            <Button type="button" size="compact-xs" variant="subtle" onClick={submit}>
              {search.provider.label}
            </Button>
          )
        }
        data-mantine-stop-propagation
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          event.stopPropagation();
          if (phone) setSearching(undefined);
          else event.currentTarget.blur();
        }}
      />
    </Box>
  );
  return (
    <Modal.Root
      id={id}
      opened={opened}
      keepMounted={keepMounted}
      fullScreen
      onClose={closeWhenTop(id, onClose)}
      closeOnEscape={!busy}
      classNames={{ header: classes.header, content: classes.content, body: classes.body }}
      styles={
        typing && (keyboard.top > 0 || keyboard.inset > 0)
          ? {
              inner: { top: keyboard.top, bottom: keyboard.inset },
              content: { maxHeight: "100%", minHeight: 0 },
            }
          : undefined
      }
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
            !target.closest("a, button, form, input, label, [role=combobox]") &&
            !layerAbove(body.current)
          )
            scrollToTop(body.current, motion > 0);
        }}
      >
        <FocusTrap.InitialFocus />
        <Modal.Header ref={header}>
          <Modal.Title className={classes.title}>
            {searchOpen ? <VisuallyHidden>{title}</VisuallyHidden> : title}
          </Modal.Title>
          {searchOpen ? (
            field
          ) : (
            <>
              <Group className={classes.where} gap="xs" wrap="nowrap" flex={1} miw={0}>
                {where}
              </Group>
              {search &&
                (phone ? (
                  <Tooltip label={search.label}>
                    <ActionIcon
                      variant={search.value ? "light" : "subtle"}
                      color={search.value ? undefined : "gray"}
                      aria-label={search.label}
                      onClick={() => setSearching(search.label)}
                    >
                      <Search size={18} />
                    </ActionIcon>
                  </Tooltip>
                ) : (
                  field
                ))}
            </>
          )}
          {!searchOpen && headerActions}
          <Modal.CloseButton disabled={busy} aria-label="Close" ms={0} />
        </Modal.Header>
        <Modal.Body
          ref={body}
          style={{
            ["--studio-browser-room" as string]: `${room}px`,
            ["--studio-browser-navigation-width" as string]: `${rooms.navigation?.width ?? 0}px`,
          }}
        >
          {children}
          {(history || onHome || onRefresh) && (
            <ActionBarSurface
              ref={measureNavigation}
              aria-label="Navigation"
              className={classes.navigation}
            >
              {(
                [
                  [history, "Back", ChevronLeft, onBack, false],
                  [history, "Forward", ChevronRight, onForward, false],
                  [Boolean(onHome), "Home", Home, onHome, false],
                  [Boolean(onRefresh), "Refresh", icons.refresh, onRefresh, refreshing],
                ] as const
              ).map(
                ([visible, label, Icon, action, disabled]) =>
                  visible && (
                    <Tooltip key={label} label={label}>
                      <ActionIcon
                        variant="subtle"
                        color="gray"
                        aria-label={label}
                        disabled={!action || disabled}
                        onClick={action}
                      >
                        <Icon size={18} />
                      </ActionIcon>
                    </Tooltip>
                  ),
              )}
            </ActionBarSurface>
          )}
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

export function BrowserDocument({
  label,
  pending,
  ...props
}: ComponentPropsWithRef<"iframe"> & {
  label: string;
  pending: boolean;
}) {
  return (
    <div className={classes.document}>
      {pending && <LoadingState fill label={`Loading ${label}`} />}
      <iframe {...props} className={classes.frame} aria-busy={pending} />
    </div>
  );
}
