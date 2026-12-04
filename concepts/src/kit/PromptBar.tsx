import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { TextArea, TextField } from "react-aria-components";

import { IconButton } from "./Button";

import styles from "./PromptBar.module.css";

type PromptBarProps = {
  label: string;
  onChange: (value: string) => void;
  onSubmit: (value: string) => void;
  /** Shown above the input while expanded: model, aspect, count, attachments, chat context. */
  options?: ReactNode;
  /** True while a submission is in flight; the send button shows it and input stays editable. */
  pending?: boolean;
  placeholder: string;
  /** The text area, e.g. to focus the composer from code. */
  ref?: Ref<HTMLTextAreaElement>;
  /** Leading control, usually a Menu of composer tools. */
  tools?: ReactNode;
  value: string;
};

const fineKeyboard = () => matchMedia("(pointer: fine)").matches;

/**
 * The always-present composer. Collapsed it is one line; focused or holding text it shows its
 * options floating above it, so expanding never moves content. Sending hides them again until
 * the next keystroke. Send is the state's one filled primary. Enter sends with a hardware
 * keyboard.
 */
export function PromptBar({
  label,
  onChange,
  onSubmit,
  options,
  pending,
  placeholder,
  ref,
  tools,
  value,
}: PromptBarProps) {
  const [open, setOpen] = useState(false);
  const expanded = open || value.length > 0;
  const canSend = value.trim().length > 0 && !pending;

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (!canSend) return;
    setOpen(false);
    onSubmit(value.trim());
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Enter" && !event.shiftKey && fineKeyboard()) submit(event);
  };
  // Grows with its content up to a cap set in CSS; the cap then scrolls.
  const area = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(ref, () => area.current as HTMLTextAreaElement, []);
  useLayoutEffect(() => {
    if (!area.current) return;
    area.current.style.blockSize = "auto";
    area.current.style.blockSize = `${area.current.scrollHeight}px`;
  }, [value]);

  return (
    <form
      className={styles.bar}
      data-expanded={expanded || undefined}
      onBlur={(event) => !event.currentTarget.contains(event.relatedTarget) && setOpen(false)}
      onFocus={() => setOpen(true)}
      onSubmit={submit}
    >
      {/* Pressing an option keeps focus (and the keyboard) in the input. */}
      {options && (
        <div
          className={styles.options}
          inert={!expanded}
          onMouseDown={(event) => event.preventDefault()}
        >
          {options}
        </div>
      )}
      <div className={styles.pill}>
        {tools}
        <TextField
          aria-label={label}
          className={styles.field}
          onChange={(next) => {
            setOpen(true);
            onChange(next);
          }}
          value={value}
        >
          <TextArea
            className={styles.input}
            onKeyDown={onKeyDown}
            placeholder={placeholder}
            ref={area}
            rows={1}
          />
        </TextField>
        <IconButton
          icon="send"
          isDisabled={!canSend}
          isPending={pending}
          label="Send"
          tone="primary"
          type="submit"
        />
      </div>
    </form>
  );
}
