import {
  ActionIcon,
  Badge,
  Group,
  Menu,
  Paper,
  Progress,
  Stack,
  Switch,
  Text,
  UnstyledButton,
} from "@mantine/core";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { dreamViews } from "studio-web/dream";

import { menuWidth } from "../../theme";
import { icons } from "../../ui/icons";
import { NameWithFlags } from "../../ui/NameWithFlags";
import { PopupTooltip } from "../../ui/PopupTooltip";
import {
  type DreamProject,
  briefFields,
  constraintBadges,
  useProjectSwitch,
} from "./ProjectFields";
import { Thumbnail } from "./ResultGrid";
import { resultsOf } from "./results";

const resultsShown = 8;

/** A project's flags, which follow its name: Disabled, or Higher Priority where set. */
export function ProjectFlags({ project }: { project: DreamProject }) {
  if (!project.enabled)
    return (
      <Badge color="yellow" style={{ flexShrink: 0 }}>
        Disabled
      </Badge>
    );
  return project.favoured ? <Badge style={{ flexShrink: 0 }}>Higher Priority</Badge> : null;
}

/** How a project's results fare, and its share of Dream's project turns while it shares them. */
export function ProjectStatsLine({ project }: { project: DreamProject }) {
  const { stats } = project;
  const share = Math.round(stats.share * 100);
  const chips = [
    `Kept ${stats.kept}`,
    `Liked ${stats.liked}`,
    `Missed Brief ${stats.missed}`,
    ...(stats.review === null ? [] : [`Brief Score ${stats.review.toFixed(1)}/10`]),
  ];
  return (
    <Stack gap={6}>
      <Group gap={6}>
        {chips.map((chip) => (
          <Badge key={chip} color="gray">
            {chip}
          </Badge>
        ))}
      </Group>
      {project.enabled && stats.share > 0 && stats.share < 1 && (
        <Group gap="xs" wrap="nowrap">
          <Progress.Root flex={1} size="sm">
            <Progress.Section value={share} aria-label={`${share}% of Dream project turns`} />
          </Progress.Root>
          <Text size="xs" c="dimmed" style={{ whiteSpace: "nowrap" }}>
            {share}% of Dream project turns
          </Text>
        </Group>
      )}
    </Stack>
  );
}

export function ConstraintBadges({
  project,
  modelName,
}: {
  project: DreamProject;
  modelName: (id: string) => string;
}) {
  const badges = constraintBadges(project.constraints, modelName);
  if (!badges.length) return null;
  return (
    <Group gap={6}>
      {badges.map((badge) => (
        <Badge key={badge} color="gray">
          {badge}
        </Badge>
      ))}
    </Group>
  );
}

/** The project's switch: Enabled in its sheet, Enable <name> on its card. */
export function ProjectSwitch({
  project,
  field,
  label,
}: {
  project: DreamProject;
  field: "enabled" | "favoured" | "localTaste";
  label: string;
}) {
  const save = useProjectSwitch(project);
  // Contribute to Taste is the opposite of keeping verdicts local.
  const on = field === "localTaste" ? !project.localTaste : project[field];
  return (
    <Switch
      aria-label={label}
      checked={on}
      onChange={(event) => {
        const checked = event.currentTarget.checked;
        save.mutate({ [field]: field === "localTaste" ? !checked : checked });
      }}
    />
  );
}

/**
 * A project in Dream › Projects: its name opening its sheet, flags and what is new since the last
 * visit (`since`), its Enabled switch and ⋯ menu, a line of its brief, its newest results, limits
 * and stats.
 */
export function ProjectCard({
  project,
  since,
  modelName,
  onEdit,
  onDelete,
}: {
  project: DreamProject;
  since: number | null;
  modelName: (id: string) => string;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const navigate = useNavigate();
  const favour = useProjectSwitch(project);
  const results = resultsOf(
    useInfiniteQuery(dreamViews.results(project.id)).data?.pages.flatMap(
      (page) => page.cards ?? [],
    ) ?? [],
  );
  const fresh = since === null ? 0 : results.filter((result) => result.at > since).length;
  const open = () => navigate(`/dream/projects/${project.id}`, { state: { fromProjects: true } });
  const summary = briefFields
    .filter(([key]) => key !== "avoid" && project.brief[key])
    .map(([key, label]) => `${label}: ${project.brief[key]}`)
    .join(" · ");
  const strip = results.slice(0, resultsShown);
  return (
    <Paper withBorder p="md" radius="md" component="section" aria-label={project.name}>
      <Stack gap="xs">
        <Group justify="space-between" wrap="nowrap" gap="xs">
          <NameWithFlags
            name={
              <UnstyledButton onClick={open} miw={0} aria-label={`Open ${project.name}`}>
                <Text size="sm" fw={600} truncate>
                  {project.name}
                </Text>
              </UnstyledButton>
            }
            flags={
              (!project.enabled || project.favoured || fresh > 0) && (
                <>
                  <ProjectFlags project={project} />
                  {fresh > 0 && <Badge style={{ flexShrink: 0 }}>{fresh} New</Badge>}
                </>
              )
            }
          />
          <Group gap="xs" wrap="nowrap" style={{ flexShrink: 0 }}>
            <ProjectSwitch project={project} field="enabled" label={`Enable ${project.name}`} />
            <Menu position="bottom-end" width={menuWidth}>
              <PopupTooltip label="Actions">
                <Menu.Target>
                  <ActionIcon
                    variant="subtle"
                    color="gray"
                    aria-label={`Actions for ${project.name}`}
                  >
                    <icons.more size={16} />
                  </ActionIcon>
                </Menu.Target>
              </PopupTooltip>
              <Menu.Dropdown>
                <Menu.Item
                  renderRoot={(props) => <button {...props} role="menuitemcheckbox" />}
                  aria-checked={project.favoured}
                  closeMenuOnClick={false}
                  leftSection={<icons.pacing size={16} />}
                  rightSection={
                    // The row is the control; the switch only shows its state.
                    <Switch
                      size="xs"
                      checked={project.favoured}
                      readOnly
                      tabIndex={-1}
                      aria-hidden
                      style={{ pointerEvents: "none" }}
                    />
                  }
                  onClick={() => favour.mutate({ favoured: !project.favoured })}
                >
                  Higher Priority
                </Menu.Item>
                <Menu.Item leftSection={<icons.edit size={16} />} onClick={onEdit}>
                  Edit
                </Menu.Item>
                <Menu.Divider />
                <Menu.Item color="red" leftSection={<icons.delete size={16} />} onClick={onDelete}>
                  Delete
                </Menu.Item>
              </Menu.Dropdown>
            </Menu>
          </Group>
        </Group>
        {summary && (
          <Text size="sm" c="dimmed" lineClamp={2}>
            {summary}
          </Text>
        )}
        {strip.length > 0 && (
          <Group gap={6} wrap="nowrap" style={{ overflow: "hidden" }} aria-hidden>
            {strip.map((result) => (
              <UnstyledButton
                key={result.key}
                tabIndex={-1}
                w={56}
                h={56}
                style={{
                  flexShrink: 0,
                  borderRadius: "var(--mantine-radius-md)",
                  overflow: "hidden",
                }}
                onClick={open}
              >
                <Thumbnail media={result.media} title={result.title} />
              </UnstyledButton>
            ))}
          </Group>
        )}
        <ConstraintBadges project={project} modelName={modelName} />
        <ProjectStatsLine project={project} />
      </Stack>
    </Paper>
  );
}
