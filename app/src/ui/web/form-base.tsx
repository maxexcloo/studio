// Legacy's setting rows, loaded with the first form shown: a label (and an optional muted
// description) on the left, the control on the right, hairlines between rows and Title Case
// section headings in muted semibold. The Danger Zone heading is red.
import { cn } from "cn";
import { ChevronDown } from "lucide-react";
import { use } from "react";

import { FormColumn } from "../FormColumn";
import { Control } from "../FormControl";
import type { FormSection, FormViewProps } from "../types";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./collapsible";

function Heading({ danger, title }: { danger?: boolean; title: string }) {
  return (
    <h3
      className={cn(
        "pt-5 pb-1 text-sm font-semibold",
        danger ? "text-destructive" : "text-muted-foreground",
      )}
    >
      {title}
    </h3>
  );
}

function SectionView({ section }: { section: FormSection }) {
  const body = (
    <>
      <div>
        {section.fields.map((field) => (
          <Control key={field.id} field={field} />
        ))}
      </div>
      {section.footer && <p className="pb-2 text-xs text-muted-foreground">{section.footer}</p>}
    </>
  );
  return section.collapsed ? (
    <Collapsible>
      <CollapsibleTrigger className="group flex w-full items-center justify-between pt-5 pb-1 text-sm font-semibold text-muted-foreground hover:text-foreground">
        {section.title}
        <ChevronDown className="size-4 transition-transform duration-160 group-data-[panel-open]:rotate-180" />
      </CollapsibleTrigger>
      <CollapsibleContent>{body}</CollapsibleContent>
    </Collapsible>
  ) : (
    <section>
      {section.title && <Heading danger={section.danger} title={section.title} />}
      {body}
    </section>
  );
}

const List = ({ sections }: FormViewProps) =>
  sections.map((section) => <SectionView key={section.id} section={section} />);

/** The rows alone, padded for a popover or drawer that brings its own frame. */
export function Sections({ sections }: FormViewProps) {
  return (
    <div className="px-4 pb-4">
      <List sections={sections} />
    </div>
  );
}

/** A scrolling page of rows. On desktop the page's own column sets the edge its title shares. */
export function FormView({ sections }: FormViewProps) {
  const column = use(FormColumn);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div
        className={cn("w-full max-w-3xl pb-24", column ? "px-4 lg:px-0" : "mx-auto px-4 sm:px-5")}
      >
        <List sections={sections} />
      </div>
    </div>
  );
}
