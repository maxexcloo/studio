// A Dream project's editor: new, an existing project, or a suggestion from the Inbox accepted with
// edits. It loads what it edits first, then keeps the edits until saved.
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";

import {
  blankProject,
  type DreamProjectInput,
  inputOf,
  useInbox,
  useInboxActions,
  useProject,
  useProjectActions,
} from "@/data/dreamProjects";
import { useEntries } from "@/data/library";
import { notify } from "@/ui/feedback";
import { FormView } from "@/ui/Form";
import { Header } from "@/ui/Header";
import { Loading } from "@/ui/Loading";
import { Screen } from "@/ui/Screen";

import { formOf, inputFrom, type ProjectForm, projectSections } from "./projectFields";

function Editor({
  base,
  onSave,
  title,
  verb,
}: {
  base: DreamProjectInput;
  onSave: (input: DreamProjectInput) => void;
  title: string;
  verb: string;
}) {
  const [form, setForm] = useState<ProjectForm>(() => formOf(base));
  const people = useEntries("people").items.map((person) => ({
    label: person.name || person.id,
    value: person.id,
  }));
  const change = (patch: Partial<ProjectForm>) =>
    setForm((previous) => ({ ...previous, ...patch }));
  const save = () => {
    if (!form.name.trim() || !form.description.trim())
      return notify("Name the project and write its brief.", "warning");
    onSave(inputFrom(form, base));
  };
  return (
    <>
      <Header action={{ icon: "check", key: "save", onPress: save, title: verb }} title={title} />
      <FormView sections={projectSections(form, change, people)} />
    </>
  );
}

export function DreamProjectEditor() {
  const params = useLocalSearchParams<{ id: string; proposal?: string }>();
  const id = params.id === "new" ? 0 : Number(params.id);
  const project = useProject(id, id > 0);
  const inbox = useInbox();
  const { save } = useProjectActions();
  const { accept } = useInboxActions();
  const proposal = params.proposal
    ? inbox.data?.proposals?.find((each) => each.id === Number(params.proposal))
    : undefined;

  const loading = (id > 0 && !project.data) || (params.proposal && !proposal);
  const base = proposal?.draft ?? (project.data ? inputOf(project.data) : blankProject);
  const done = () =>
    router.canGoBack() ? router.back() : router.replace("/dream/projects" as never);
  const onSave = (input: DreamProjectInput) => {
    if (proposal)
      return accept.mutate(
        { draft: input, proposal: proposal.id },
        { onSuccess: () => (notify(`Accepted ${proposal.title}`), done()) },
      );
    save.mutate(
      { input, project: id || undefined },
      { onSuccess: () => (notify("Saved", "success"), done()) },
    );
  };

  return (
    <Screen below grouped>
      {loading ? (
        <>
          <Header title="Project" />
          <Loading />
        </>
      ) : (
        <Editor
          base={base}
          onSave={onSave}
          title={proposal ? proposal.title : id ? "Edit Project" : "New Project"}
          verb={proposal ? "Accept" : id ? "Save" : "Create"}
        />
      )}
    </Screen>
  );
}
