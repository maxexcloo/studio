// A pushed editor for one administration record, as Library records have: Save in the bar while
// there are changes, the rows, and a failure or loading state in their place.

import { Empty } from "@/ui/Empty";
import { FormView } from "@/ui/Form";
import { Header } from "@/ui/Header";
import { Loading } from "@/ui/Loading";
import { Screen } from "@/ui/Screen";
import type { FormSection } from "@/ui/types";

type Props = {
  failed: boolean;
  loading: boolean;
  onRetry: () => void;
  /** Absent when there is nothing to save or the record cannot be changed here. */
  onSave?: () => void;
  sections: FormSection[];
  title: string;
};

export function Editor({ failed, loading, onRetry, onSave, sections, title }: Props) {
  return (
    <Screen below grouped>
      <Header
        action={onSave && { icon: "check", key: "save", onPress: onSave, title: "Save" }}
        title={title}
      />
      {failed ? (
        <Empty
          action={{ key: "retry", onPress: onRetry, title: "Retry" }}
          failed
          title="This record could not load."
        />
      ) : loading ? (
        <Loading />
      ) : (
        <FormView sections={sections} />
      )}
    </Screen>
  );
}
