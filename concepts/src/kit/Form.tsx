import type { ReactNode } from "react";
import { Button as AriaButton, Switch as AriaSwitch } from "react-aria-components";

import { Icon } from "./Icon";

import styles from "./Form.module.css";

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
      {title && <h2 className={styles.title}>{title}</h2>}
      <div className={styles.rows}>{children}</div>
      {footer && <p className={styles.footer}>{footer}</p>}
    </section>
  );
}

type FormRowProps = {
  /** Trailing control or value: a Switch, a value, a Menu trigger. */
  children?: ReactNode;
  detail?: string;
  /** Marks this row as the chosen option in a list, with a check. */
  isSelected?: boolean;
  label: string;
  /** Leading icon or thumbnail (an Icon or a Media in a small box). */
  leading?: ReactNode;
  /** Makes the whole row a button: a chevron when it navigates, a check when it selects. */
  onPress?: () => void;
};

/** One row in a FormGroup: label on the leading side, control or value on the trailing side. */
export function FormRow({ children, detail, isSelected, label, leading, onPress }: FormRowProps) {
  const content = (
    <>
      {leading && <span className={styles.leading}>{leading}</span>}
      <span className={styles.text}>
        <span>{label}</span>
        {detail && <span className={styles.detail}>{detail}</span>}
      </span>
      {children}
      {isSelected !== undefined ? (
        <span className={styles.check}>{isSelected && <Icon name="check" size="small" />}</span>
      ) : (
        onPress && <Icon name="chevron" size="small" />
      )}
    </>
  );
  return onPress ? (
    <AriaButton
      aria-current={isSelected || undefined}
      className={styles.row}
      data-current={isSelected || undefined}
      onPress={onPress}
    >
      {content}
    </AriaButton>
  ) : (
    <div className={styles.row}>{content}</div>
  );
}

type SwitchProps = {
  description?: string;
  isSelected?: boolean;
  label: string;
  onChange?: (selected: boolean) => void;
};

/** A switch row: the whole row toggles. */
export function Switch({ description, label, ...props }: SwitchProps) {
  return (
    <AriaSwitch {...props} className={styles.row}>
      <span className={styles.text}>
        <span>{label}</span>
        {description && <span className={styles.detail}>{description}</span>}
      </span>
      <span aria-hidden="true" className={styles.track}>
        <span className={styles.knob} />
      </span>
    </AriaSwitch>
  );
}
