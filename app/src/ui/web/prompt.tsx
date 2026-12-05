// The one prompt input on the web: the composer dock and the viewer both use this field and send.
// Enter (or Mod+Enter) sends; Shift+Enter adds a line.
import { cn } from "cn";
import { ArrowUp } from "lucide-react";
import type { Ref } from "react";

import { Button } from "./button";

export function PromptField({
  autoFocus,
  grow,
  onChange,
  onSubmit,
  placeholder,
  ref,
  value,
}: {
  autoFocus?: boolean;
  grow?: boolean;
  onChange: (text: string) => void;
  onSubmit: () => void;
  placeholder: string;
  ref?: Ref<HTMLTextAreaElement>;
  value: string;
}) {
  return (
    <textarea
      ref={ref}
      aria-label={placeholder}
      autoFocus={autoFocus}
      className={cn(
        "field-sizing-content max-h-60 min-h-11 w-full resize-none bg-transparent px-3 py-2.5 text-base leading-6 text-foreground outline-none placeholder:text-muted-foreground",
        grow && "min-h-24",
      )}
      enterKeyHint="send"
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
          event.preventDefault();
          onSubmit();
        }
      }}
      placeholder={placeholder}
      rows={1}
      value={value}
    />
  );
}

/** The amber send: labelled ("Generate Images") in the expanded composer, an arrow elsewhere. */
export function PromptSend({
  disabled,
  label,
  onPress,
}: {
  disabled: boolean;
  label?: string;
  onPress?: () => void;
}) {
  const type = onPress ? "button" : "submit";
  return label ? (
    <Button className="max-sm:flex-1" disabled={disabled} onClick={onPress} size="lg" type={type}>
      {label}
      <ArrowUp className="size-4" strokeWidth={2.25} />
    </Button>
  ) : (
    <Button aria-label="Send" disabled={disabled} onClick={onPress} size="icon-lg" type={type}>
      <ArrowUp strokeWidth={2.25} />
    </Button>
  );
}
