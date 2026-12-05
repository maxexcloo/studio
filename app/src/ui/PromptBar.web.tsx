// Legacy's composer dock: a glass bar floating above the page with the prompt, the AI wand and the
// amber send. With composer chips it expands in place on focus (desktop) or opens as a full-height
// drawer (phones) to show the chips and a footer: Image or Video, Clear, Recent and the primary.
// It collapses on a press outside the dock and its popups, or when focus moves to something outside
// them: the dock's capture handlers see presses and focus in its popups too, because React events
// pass through portals. A closing menu drops focus to the page, which doesn't count.
import { cn } from "cn";
import { X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { questionOpen } from "./feedback";
import { Menu } from "./Menu";
import { Segmented } from "./Segmented";
import { Panel } from "./Sheet";
import type { PromptBarProps } from "./types";
import { usePhone } from "./useWide";
import { Button } from "./web/button";
import { PromptField, PromptSend } from "./web/prompt";

export function PromptBar({
  accessory,
  history,
  mode,
  notice,
  status,
  onChange,
  onClear,
  onFiles,
  onSubmit,
  placeholder,
  submitLabel,
  suggestions,
  tools,
  value,
}: PromptBarProps) {
  const phone = usePhone();
  const [expanded, setExpanded] = useState(false);
  // Set by a press or focus inside the dock or its popups, before the page's listeners see it.
  const inside = useRef(false);
  useEffect(() => {
    if (!expanded || phone) return;
    // A question the dock asked, such as Custom Size, keeps it open while it is answered.
    const outside = () => {
      if (!inside.current && !questionOpen()) setExpanded(false);
      inside.current = false;
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [expanded, phone]);
  const within = () => {
    inside.current = true;
  };
  const composer = Boolean(accessory);
  const empty = !value.trim();
  const blocked = empty || Boolean(notice);
  const submit = () => {
    if (blocked) return;
    onSubmit(value.trim());
    setExpanded(false);
  };

  const wand = tools && <Menu {...tools} variant="icon" />;
  // Completions and the blocker sit above and below the prompt wherever the dock shows it.
  const above = suggestions && suggestions.length > 0 && (
    <div className="flex flex-wrap gap-1 px-1 pb-1">
      {suggestions.map((action) => (
        <Button key={action.key} onClick={action.onPress} size="sm" type="button" variant="ghost">
          {action.title}
        </Button>
      ))}
    </div>
  );
  const below = notice ? (
    <p className="px-3 pt-1 text-xs text-destructive">{notice}</p>
  ) : (
    status && <p className="px-3 pt-1 text-xs text-muted-foreground">{status}</p>
  );
  const images = (list: FileList | undefined) =>
    [...(list ?? [])].filter((file) => file.type.startsWith("image/"));
  const footer = (
    <>
      {mode && <Segmented {...mode} compact />}
      <div className="flex-1" />
      {onClear && (
        <Button
          aria-label="Clear"
          disabled={empty}
          onClick={onClear}
          size="icon"
          title="Clear"
          variant="ghost"
        >
          <X />
        </Button>
      )}
      {history && <Menu {...history} variant="icon" />}
    </>
  );

  const shell = (children: ReactNode, full?: boolean) => (
    <form
      className={cn(
        "glass pointer-events-auto mx-auto w-full max-w-[820px] rounded-2xl shadow-xl ring-1 ring-border transition-[padding] duration-160",
        full ? "p-4 ring-muted-foreground/40" : "p-2",
      )}
      // Capture: popups such as menu items stop the press from bubbling.
      onPointerDownCapture={within}
      onFocus={() => {
        if (composer && !phone) setExpanded(true);
      }}
      onFocusCapture={within}
      onDragOver={(event) => {
        if (onFiles && event.dataTransfer.types.includes("Files")) event.preventDefault();
      }}
      onDrop={(event) => {
        const files = images(event.dataTransfer.files);
        if (!onFiles || !files.length) return;
        event.preventDefault();
        onFiles(files);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) setExpanded(false);
      }}
      onPaste={(event) => {
        const files = images(event.clipboardData.files);
        if (!onFiles || !files.length) return;
        event.preventDefault();
        onFiles(files);
      }}
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {children}
    </form>
  );

  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 px-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:px-4 sm:pb-4">
      {expanded && !phone
        ? shell(
            <div className="grid gap-3">
              {above}
              <div className="flex items-start gap-1">
                <PromptField
                  autoFocus
                  grow
                  onChange={onChange}
                  onSubmit={submit}
                  placeholder={placeholder}
                  value={value}
                />
                {wand}
              </div>
              {below}
              <div className="flex flex-wrap gap-1.5">{accessory}</div>
              <div className="flex flex-wrap items-center gap-1">
                {footer}
                <PromptSend disabled={blocked} label={submitLabel} />
              </div>
            </div>,
            true,
          )
        : shell(
            <>
              {above}
              <div className="flex items-end gap-1">
                {composer && phone ? (
                  <button
                    className={cn(
                      "h-11 min-w-0 flex-1 truncate px-3 text-left text-base",
                      value ? "text-foreground" : "text-muted-foreground",
                    )}
                    onClick={() => setExpanded(true)}
                    type="button"
                  >
                    {value || placeholder}
                  </button>
                ) : (
                  <PromptField
                    onChange={onChange}
                    onSubmit={submit}
                    placeholder={placeholder}
                    value={value}
                  />
                )}
                {wand}
                <PromptSend disabled={blocked} />
              </div>
              {below}
            </>,
          )}
      {composer && phone && (
        <Panel
          footer={
            <div className="grid w-full gap-3">
              <div className="flex flex-wrap gap-1.5">{accessory}</div>
              <div className="flex w-full items-center gap-1">
                {footer}
                <PromptSend disabled={blocked} label="Generate" onPress={submit} />
              </div>
            </div>
          }
          full
          onClose={() => setExpanded(false)}
          open={expanded}
          title="Generate"
        >
          {above}
          <div className="flex items-start gap-1 p-2">
            <PromptField
              autoFocus
              grow
              onChange={onChange}
              onSubmit={submit}
              placeholder={placeholder}
              value={value}
            />
            {wand}
          </div>
          {below}
        </Panel>
      )}
    </div>
  );
}
