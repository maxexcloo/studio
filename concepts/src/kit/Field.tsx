import type { ReactNode } from "react";
import {
  Button as AriaButton,
  FieldError,
  Input,
  Label,
  Switch as AriaSwitch,
  Text,
  TextField,
  type TextFieldProps,
} from "react-aria-components";

import { Icon } from "./Icon";

import styles from "./Field.module.css";

type FieldProps = Omit<TextFieldProps, "children" | "className" | "style"> & {
  description?: string;
  errorMessage?: string;
  label: string;
  placeholder?: string;
};

/** A labelled text field with optional description and validation message. */
export function Field({ description, errorMessage, label, placeholder, ...props }: FieldProps) {
  return (
    <TextField {...props} className={styles.field}>
      <Label className={styles.label}>{label}</Label>
      <Input className={styles.input} placeholder={placeholder} />
      {description && (
        <Text className={styles.description} slot="description">
          {description}
        </Text>
      )}
      <FieldError className={styles.error}>{errorMessage}</FieldError>
    </TextField>
  );
}

/** An inset group of rows with an optional heading and footer, like iOS Settings. */
export function FormGroup({
  children,
  footer,
  title,
}: {
  children: ReactNode;
  footer?: string;
  title?: string;
}) {
  return (
    <section className={styles.group}>
      {title && <h2 className={styles.groupTitle}>{title}</h2>}
      <div className={styles.rows}>{children}</div>
      {footer && <p className={styles.footer}>{footer}</p>}
    </section>
  );
}

type FormRowProps = {
  /** Trailing control: a Switch, a value, a Menu trigger. */
  children?: ReactNode;
  detail?: string;
  label: string;
  /** Makes the whole row a navigation button with a chevron. */
  onPress?: () => void;
};

/** One row in a FormGroup: label on the leading side, control or value on the trailing side. */
export function FormRow({ children, detail, label, onPress }: FormRowProps) {
  const content = (
    <>
      <span className={styles.rowText}>
        <span>{label}</span>
        {detail && <span className={styles.detail}>{detail}</span>}
      </span>
      {children}
      {onPress && <Icon name="chevron" size="small" />}
    </>
  );
  return onPress ? (
    <AriaButton className={styles.row} onPress={onPress}>
      {content}
    </AriaButton>
  ) : (
    <div className={styles.row}>{content}</div>
  );
}

type SwitchProps = { isSelected?: boolean; label: string; onChange?: (selected: boolean) => void };

/** A switch row: the whole row toggles. */
export function Switch({ label, ...props }: SwitchProps) {
  return (
    <AriaSwitch {...props} className={styles.row}>
      <span className={styles.rowText}>{label}</span>
      <span aria-hidden="true" className={styles.track}>
        <span className={styles.knob} />
      </span>
    </AriaSwitch>
  );
}
