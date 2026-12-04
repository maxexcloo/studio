import {
  Button as AriaButton,
  FieldError,
  Input,
  Label,
  SearchField as AriaSearchField,
  type SearchFieldProps as AriaSearchFieldProps,
  Text,
  TextArea,
  TextField,
  type TextFieldProps,
} from "react-aria-components";

import { Icon } from "./Icon";

import styles from "./Field.module.css";

type FieldProps = Omit<TextFieldProps, "children" | "className" | "style"> & {
  description?: string;
  errorMessage?: string;
  label: string;
  /** A text area that grows with its content up to five lines, then scrolls. */
  multiline?: boolean;
  placeholder?: string;
};

/** A labelled text field with optional description and validation message. */
export function Field({
  description,
  errorMessage,
  label,
  multiline,
  placeholder,
  ...props
}: FieldProps) {
  return (
    <TextField {...props} className={styles.field}>
      <Label className={styles.label}>{label}</Label>
      {multiline ? (
        <TextArea className={styles.input} data-multiline placeholder={placeholder} rows={3} />
      ) : (
        <Input className={styles.input} placeholder={placeholder} />
      )}
      {description && (
        <Text className={styles.description} slot="description">
          {description}
        </Text>
      )}
      <FieldError className={styles.error}>{errorMessage}</FieldError>
    </TextField>
  );
}

type SearchFieldProps = Omit<AriaSearchFieldProps, "children" | "className" | "style"> & {
  /** Accessible name; the visible hint is the placeholder. */
  label: string;
  placeholder: string;
};

/** A search field with a clear button; Escape clears. */
export function SearchField({ label, placeholder, ...props }: SearchFieldProps) {
  return (
    <AriaSearchField {...props} aria-label={label} className={styles.search}>
      <Icon name="search" size="small" />
      <Input className={styles.searchInput} placeholder={placeholder} />
      <AriaButton className={styles.clear}>
        <Icon name="close" size="small" />
      </AriaButton>
    </AriaSearchField>
  );
}
