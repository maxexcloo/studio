// Legacy's composer dock: a glass bar floating above the page with the prompt, the AI wand and the
// amber send. With composer chips it expands in place on focus (desktop) or opens as a full-height
// drawer (phones) to show the chips and a footer: Image or Video, Clear, Recent and the primary.
// It collapses once focus leaves the dock and its popups (React focus events bubble out of portals).
import { cn } from "cn";
import { X } from "lucide-react";
import { type ReactNode, useRef, useState } from "react";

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
  onChange,
  onClear,
  onSubmit,
  placeholder,
  submitLabel,
  tools,
  value,
}: PromptBarProps) {
  const phone = usePhone();
  const [expanded, setExpanded] = useState(false);
  const leaving = useRef<ReturnType<typeof setTimeout>>(undefined);
  const composer = Boolean(accessory);
  const empty = !value.trim();
  const submit = () => {
    if (empty) return;
    onSubmit(value.trim());
    setExpanded(false);
  };

  const wand = tools && <Menu {...tools} variant="icon" />;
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
      onBlur={() => {
        if (!full) return;
        leaving.current = setTimeout(() => setExpanded(false));
      }}
      onFocus={() => {
        clearTimeout(leaving.current);
        if (composer && !phone) setExpanded(true);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) setExpanded(false);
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
              <div className="flex flex-wrap gap-1.5">{accessory}</div>
              <div className="flex flex-wrap items-center gap-1">
                {footer}
                <PromptSend disabled={empty} label={submitLabel} />
              </div>
            </div>,
            true,
          )
        : shell(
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
              <PromptSend disabled={empty} />
            </div>,
          )}
      {composer && phone && (
        <Panel
          footer={
            <div className="grid w-full gap-3">
              <div className="flex flex-wrap gap-1.5">{accessory}</div>
              <div className="flex w-full items-center gap-1">
                {footer}
                <PromptSend disabled={empty} label="Generate" onPress={submit} />
              </div>
            </div>
          }
          full
          onClose={() => setExpanded(false)}
          open={expanded}
          title="Generate"
        >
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
        </Panel>
      )}
    </div>
  );
}
