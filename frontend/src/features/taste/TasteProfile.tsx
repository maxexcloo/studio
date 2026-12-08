import { Button, Chip, Group, Input, NavLink, Stack, TagsInput } from "@mantine/core";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { type ReactNode, useState } from "react";
import { api } from "studio-web";
import { tasteQueries } from "studio-web/taste";

import { ConfirmDialog, DialogFooter } from "../../ui/ConfirmDialog";
import { icons } from "../../ui/icons";
import { LoadFailed } from "../../ui/LoadFailed";
import { LoadingState } from "../../ui/LoadingState";
import { PhoneModal } from "../../ui/PhoneModal";
import { plural } from "../../ui/plural";
import { SectionHeader, SectionToolbar, ToolbarAction } from "../../ui/SectionToolbar";
import { SettingGroup, SettingRow } from "../../ui/SettingRows";
import { usePlugin } from "../auth/AccountGate";
import { LearntTaste } from "./LearntTaste";
import { maxNever, useTasteEdit } from "./tasteEdit";
import { TasteSide } from "./TasteSide";

/** Where taste applies, A–Z; Never Include applies everywhere. */
const areas = [
  ["chats", "Chats"],
  ["dream", "Dream"],
  ["writing", "Prompt Writing"],
  ["suggestions", "Suggestions"],
] as const;

/** Settings › Taste: the person's likes, dislikes and never-include list, where taste applies and what Studio learnt. */
export function TasteProfile({ heading }: { heading: ReactNode }) {
  const taste = useQuery(tasteQueries.profile());
  const dream = usePlugin("dream");
  const edit = useTasteEdit();
  const [learnt, setLearnt] = useState(false);
  const [confirming, setConfirming] = useState<"clear" | "reset" | null>(null);
  // Clearing remounts Likes and Dislikes, which hold their text while it is typed.
  const [cleared, setCleared] = useState(0);
  const reset = useMutation({
    mutationFn: () =>
      confirming === "clear"
        ? api.request("DELETE /api/plugins/taste/profile")
        : api.request("POST /api/plugins/taste/reset"),
    onSuccess: () => {
      if (confirming === "clear") setCleared((count) => count + 1);
      setConfirming(null);
    },
  });
  // Taste's events refresh what it learnt once the refresh finishes.
  const refresh = useMutation({
    mutationFn: () => api.request("POST /api/plugins/taste/refresh"),
  });
  const data = taste.data;
  const header = (
    <SectionHeader heading={heading}>
      <SectionToolbar
        label="Taste"
        actions={
          <ToolbarAction
            label="Refresh"
            aria-label="Refresh Learnt Taste"
            icon={icons.refresh}
            variant="default"
            disabled={refresh.isPending || !data?.learnt?.samples}
            onClick={() => refresh.mutate()}
          />
        }
      />
    </SectionHeader>
  );
  if (!data)
    return (
      <Stack gap="md">
        {header}
        {taste.error ? (
          <LoadFailed error={taste.error}>Couldn't load Taste.</LoadFailed>
        ) : (
          <LoadingState fill label="Loading Taste" />
        )}
      </Stack>
    );
  const own = data.preferences;
  const samples = data.learnt?.samples ?? 0;
  const empty =
    !own.likes.text &&
    !own.likes.refs?.length &&
    !own.dislikes.text &&
    !own.dislikes.refs?.length &&
    !own.never?.length;
  return (
    <Stack gap="lg">
      {header}
      <TasteSide
        key={`likes-${cleared}`}
        side="likes"
        label="Likes"
        description="What you want more of, in your own words, and models, LoRAs and shapes to favour."
        taste={data}
      />
      <TasteSide
        key={`dislikes-${cleared}`}
        side="dislikes"
        label="Dislikes"
        description="What you want less of, and models, LoRAs and shapes to use less."
        taste={data}
      />
      <TagsInput
        label="Never Include"
        description="Left out everywhere. Add a subject, prop or setting and press Enter."
        value={own.never ?? []}
        onChange={(never) => edit.mutate({ never })}
        maxTags={maxNever}
        maxLength={80}
      />
      <Input.Wrapper
        label="Use My Taste In"
        description="Likes, Dislikes and what Studio learnt shape these."
        labelElement="div"
        size="md"
      >
        <Chip.Group
          multiple
          value={own.areas ?? []}
          onChange={(next) => edit.mutate({ areas: next })}
        >
          <Group role="group" aria-label="Use My Taste In" gap="xs" mt="xs">
            {areas
              .filter(([key]) => dream || key !== "dream")
              .map(([key, label]) => (
                <Chip key={key} value={key}>
                  {label}
                </Chip>
              ))}
          </Group>
        </Chip.Group>
      </Input.Wrapper>
      <NavLink
        component="button"
        label="Learnt From Your Ratings"
        description={
          samples
            ? `${plural(samples, "rating")} so far`
            : "Like or compare results to teach Studio"
        }
        rightSection={<ChevronRight size={16} />}
        onClick={() => setLearnt(true)}
        px={0}
      />
      <SettingGroup danger>
        <SettingRow
          label="Reset Learnt Taste"
          description="Rebuild what Studio learnt from your ratings and keep your own taste."
        >
          <Button
            size="compact-sm"
            color="red"
            variant="light"
            onClick={() => setConfirming("reset")}
          >
            Reset
          </Button>
        </SettingRow>
        <SettingRow
          label="Clear Taste Profile"
          description="Clear what Studio learnt and your Likes, Dislikes and Never Include."
        >
          <Button
            size="compact-sm"
            color="red"
            variant="light"
            disabled={empty && !samples}
            onClick={() => setConfirming("clear")}
          >
            Clear
          </Button>
        </SettingRow>
      </SettingGroup>
      <PhoneModal
        opened={learnt}
        onClose={() => setLearnt(false)}
        title="Learnt From Your Ratings"
        size="lg"
      >
        <Stack>
          <LearntTaste taste={data} />
          <DialogFooter>
            <Button onClick={() => setLearnt(false)}>Done</Button>
          </DialogFooter>
        </Stack>
      </PhoneModal>
      <ConfirmDialog
        opened={confirming === "reset"}
        title="Reset Learnt Taste"
        action="Reset"
        pending={reset.isPending}
        onConfirm={() => reset.mutate()}
        onClose={() => setConfirming(null)}
      >
        Studio forgets what it learnt from your ratings and learns it again. Your Likes, Dislikes
        and Never Include stay.
      </ConfirmDialog>
      <ConfirmDialog
        opened={confirming === "clear"}
        title="Clear Taste Profile"
        action="Clear"
        pending={reset.isPending}
        onConfirm={() => reset.mutate()}
        onClose={() => setConfirming(null)}
      >
        Studio forgets what it learnt and your Likes, Dislikes and Never Include. Your gallery and
        likes stay.
      </ConfirmDialog>
    </Stack>
  );
}
