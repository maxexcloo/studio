import { ActionIcon, Badge, Text, Tooltip } from "@mantine/core";
import {
  type QueryKey,
  type UseQueryOptions,
  hashKey,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { ArrowUp } from "lucide-react";
import { useMemo, useRef } from "react";

import {
  type Change,
  type ChangeAction,
  type ChangeRequest,
  type ImageChangeAction,
  type NextStep,
  type Suggestions,
  maxSuggestions,
} from "../../../shared/suggestions";
import type { SuggestionUsageSurface } from "../../../shared/usage-statistics";
import { api } from "../../api";
import { type Action, type ActionGroups } from "../../ui/ActionBar";
import { compareNames } from "../../ui/compareNames";
import { icons } from "../../ui/icons";
import { keepFocus } from "../../ui/keepFocus";
import { keepResultMenus } from "../taste/suggestions";
import { recordUsage } from "../usage/recordUsage";
import { SuggestionImpression } from "../usage/SuggestionImpression";
import { changeSummary } from "./changeSummary";
import type { AssistantChangeOption } from "./PromptAssistant";

import classes from "./AskChange.module.css";

const actionLabels: Record<ChangeAction, string> = {
  edit: "Edit",
  recreate: "Recreate",
  animate: "Animate",
  upscale: "Upscale",
};

/** What a proposal puts in the field: an upscale keeps the prompt, so it names the change. */
export const proposalText = (proposal: Change) =>
  proposal.action === "upscale" ? proposal.label : proposal.prompt;

/** While a proposal stands, Undo leads its box's AI menu in a group of its own. */
export const proposalUndo = (undo: (() => void) | false | null | undefined): ActionGroups =>
  undo ? [[{ id: "undo", label: "Undo", icon: icons.undo, onClick: undo }]] : [];

/** The field's send (Generate, or Run for a proposal), last in its actions. */
export function SendButton({
  label,
  disabled,
  loading,
  onClick,
}: {
  label: string;
  disabled?: boolean;
  loading?: boolean;
  onClick: () => void;
}) {
  return (
    <Tooltip label={label}>
      <ActionIcon
        variant="filled"
        aria-label={label}
        disabled={disabled || loading}
        onPointerDown={keepFocus}
        onClick={onClick}
      >
        <ArrowUp size={16} />
      </ActionIcon>
    </Tooltip>
  );
}

// Keep the current suggestions while Refresh asks for others.
export function suggested(
  list: Action[],
  {
    loading,
    answered,
    failure,
    notice,
    disabled,
    onRefresh,
    onDemand,
    surface,
  }: {
    loading: boolean;
    /** An answer or failure arrived, so an empty list has a reason to show. */
    answered: boolean;
    failure?: string;
    notice?: string;
    disabled?: boolean;
    onRefresh: () => void;
    onDemand?: boolean;
    surface?: SuggestionUsageSurface;
  },
): { options: Action[]; refresh: Action } {
  // Until options arrive the list holds one greyed line: loading, or why there are none.
  const waiting: Action = {
    id: "suggestions-status",
    label: answered && !loading ? failure || "No suggestions." : "Loading…",
    disabled: true,
  };
  const prepare = onDemand && !list.length && answered;
  const options = list.length
    ? list.map((option) => (disabled ? { ...option, disabled } : option))
    : prepare && !loading && !failure
      ? []
      : [waiting];
  if (surface && !disabled && options.length) {
    options[0] = {
      ...options[0],
      whenShown: (
        <SuggestionImpression
          key={surface}
          surface={surface}
          outcome={list.length ? "ready" : answered && !loading ? "unavailable" : undefined}
        />
      ),
    };
  }
  return {
    options,
    refresh: {
      id: "refresh",
      label: prepare ? "Get Suggestions" : "Refresh",
      ...(!options.length &&
        surface &&
        !disabled && {
          whenShown: <SuggestionImpression surface={surface} outcome="unavailable" />,
        }),
      description: loading ? undefined : notice,
      icon: icons.refresh,
      keepOpen: true,
      disabled: disabled || loading,
      onClick: onRefresh,
    },
  };
}

/**
 * Changes that fit the image or draft, loaded once enabled and cached per item or prompt.
 */
export function useChangeSuggestions<K extends QueryKey>({
  query,
  fresh,
  onDemand,
  surface,
  enabled,
  disabled,
  onPick,
}: {
  query: UseQueryOptions<Suggestions<NextStep>, Error, Suggestions<NextStep>, K>;
  fresh: (refresh: boolean) => Promise<Suggestions<NextStep>>;
  onDemand?: boolean;
  surface: SuggestionUsageSurface;
  enabled: boolean;
  disabled?: boolean;
  onPick: (request: string) => void;
}) {
  const client = useQueryClient();
  const steps = useQuery({ ...query, enabled });
  const refresh = useMutation({
    mutationFn: ({ fetch }: { key: K; fetch: () => ReturnType<typeof fresh> }) => fetch(),
    onSuccess: async (answer, { key }) => {
      if (answer.resultMenus) await keepResultMenus(client, key, answer.resultMenus);
      client.setQueryData<Suggestions<NextStep>>(key, answer);
    },
  });
  const options = [...(steps.data?.suggestions ?? [])]
    .slice(0, maxSuggestions)
    .sort((a, b) => compareNames(a.label, b.label))
    .map((step): Action => ({
      id: `step:${step.label}`,
      label: step.label,
      description: step.brief,
      onClick: () => {
        recordUsage(client, {
          action: "suggestion-picked",
          surface,
          outcome: "selected",
          wait: "none",
        });
        onPick(step.request);
      },
    }));
  const currentRefresh =
    refresh.variables && hashKey(refresh.variables.key) === hashKey(query.queryKey);
  const error = (currentRefresh && refresh.error) || steps.error;
  return suggested(options, {
    surface,
    loading: Boolean(currentRefresh && refresh.isPending) || steps.isFetching,
    answered: Boolean(steps.data || error),
    failure: error?.message || steps.data?.reason,
    notice: steps.data?.notice,
    disabled,
    onDemand,
    onRefresh: () =>
      refresh.mutate({
        key: query.queryKey,
        fetch: () => fresh(!onDemand || options.length > 0),
      }),
  });
}

export const assistMenu = ({
  loading,
  settings = [],
  suggestions,
  templates,
  keepTemplateOrder = false,
  custom = [],
  others = [],
  last,
}: {
  loading?: boolean;
  settings?: Action[];
  suggestions?: ReturnType<typeof suggested>;
  templates: Action[];
  keepTemplateOrder?: boolean;
  custom?: Action[];
  others?: ActionGroups;
  last: Action[];
}): ActionGroups => {
  if (loading) return [[{ id: "loading", label: "Loading…", disabled: true }]];
  const tail = [...custom, ...(suggestions ? [suggestions.refresh] : [])];
  return [
    settings,
    [...templateGroups(templates, keepTemplateOrder), ...(suggestions?.options ?? [])],
    tail,
    ...others,
    last,
  ];
};

/** Every template sits in a group, A–Z; ungrouped ones gather under General. */
const templateGroups = (templates: Action[], keepOrder: boolean) => {
  const loose = templates.filter((action) => !action.menu);
  const general = keepOrder ? loose : [...loose].sort((a, b) => compareNames(a.label, b.label));
  return [
    ...templates.filter((action) => action.menu),
    ...(general.length
      ? [
          {
            id: "template-group:general",
            label: "General",
            disabled: general.every((action) => action.disabled) || undefined,
            menu: [general],
          },
        ]
      : []),
  ].sort((a, b) => compareNames(a.label, b.label));
};

function templateChoices<T extends AssistantChangeOption>(
  options: T[],
  pick: (option: T) => void,
  disabled?: boolean,
  action?: ImageChangeAction,
) {
  const choices: Action[] = [];
  const groups = new Map<string, Action[]>();
  for (const choice of options) {
    const { id, label, description, uncensored, actions, group } = choice;
    if (id === "custom" || (action && actions && !actions.includes(action))) continue;
    const option: Action = {
      id: `change:${id}`,
      label,
      description,
      marker: uncensored ? icons.uncensored : undefined,
      disabled,
      onClick: () => pick(choice),
    };
    const name = group || "General";
    let members = groups.get(name);
    if (!members) {
      members = [];
      groups.set(name, members);
      choices.push({ id: `change-group:${name}`, label: name, disabled, menu: [members] });
    }
    members.push(option);
  }
  for (const members of groups.values()) members.sort((a, b) => compareNames(a.label, b.label));
  return choices.sort((a, b) => compareNames(a.label, b.label));
}

export function useEditableChangeTemplates(scope: string) {
  const latest = useRef(scope);
  latest.current = scope;
  const read = useMutation({
    gcTime: 0,
    mutationFn: ({ id, action }: { id: string; action?: ImageChangeAction }) =>
      api<{ instruction: string; actions?: ImageChangeAction[] }>(
        `/api/assistant/change-templates/${encodeURIComponent(id)}${action ? `?action=${action}` : ""}`,
      ),
  });
  return (
    options: AssistantChangeOption[],
    pick: (request: string, actions?: ImageChangeAction[]) => void,
    disabled?: boolean,
    action?: ImageChangeAction,
  ) =>
    templateChoices(
      options,
      ({ id }) =>
        read.mutate(
          { id, action },
          {
            onSuccess: ({ instruction, actions }) => {
              if (scope === latest.current) pick(instruction, actions);
            },
          },
        ),
      disabled || read.isPending,
      action,
    );
}

export function changeTemplateChoices(
  options: AssistantChangeOption[],
  pick: (request: { templateId: string }) => void,
  disabled?: boolean,
  action?: ImageChangeAction,
) {
  return templateChoices(options, ({ id }) => pick({ templateId: id }), disabled, action);
}

export function changeTemplates(
  options: AssistantChangeOption[],
  pick: (request: ChangeRequest) => void,
  openCustom: () => void,
  disabled?: boolean,
  action?: ImageChangeAction,
) {
  return {
    templates: changeTemplateChoices(options, pick, disabled, action),
    custom: [
      {
        id: "custom",
        label: "Custom…",
        icon: icons.custom,
        disabled,
        onClick: openCustom,
      },
    ],
  };
}

/** A request box's AI menu fills the request with its selected instruction. */
export const requestTool = (
  templates: Action[],
  suggestions?: ReturnType<typeof suggested>,
): Action => ({
  id: "assistant",
  label: "AI",
  icon: icons.assistant,
  heading: false,
  menu: assistMenu({ suggestions, templates, last: [] }),
});

/**
 * The proposed action and what it changes, below the prompt it fills: the writer's summary, or
 * the changed words where it gave none.
 */
export function ProposalLabel({
  proposal,
  before = "",
  labels,
}: {
  proposal: Change;
  before?: string;
  /** Names an action differently where it means something else, such as the composer's Recreate. */
  labels?: Partial<Record<ChangeAction, string>>;
}) {
  const { action, label, prompt, summary } = proposal;
  const changed = useMemo(
    () => summary || (action !== "upscale" && changeSummary(before, prompt, 160)) || label,
    [action, before, label, prompt, summary],
  );
  return (
    <Text component="span" size="xs" c="dimmed" className={classes.change}>
      <Badge component="span" size="xs" aria-label="Proposed Action">
        {labels?.[action] ?? actionLabels[action]}
      </Badge>
      <span>{changed}</span>
    </Text>
  );
}
