import { createMemo, createSignal, Show } from "solid-js";

import { firstReady } from "../../data/models";
import { useSaveWorkDefaults } from "../../queries/admin";
import { noop, reportError } from "../../queries/client";
import { useModels } from "../../queries/models";
import {
  useAppSettings,
  useDeployment,
  useMe,
  useSaveSetting,
  useStudioDefaults,
} from "../../queries/settings";
import { useApplySettings } from "../../queries/setup";
import { Group } from "../../ui/group";
import { Row } from "../../ui/row";
import { NothingYet } from "../gallery/nothing-yet";
import { useSettingChoices } from "../settings/sections/config-choices";
import { DefaultRows } from "../settings/sections/default-rows";
import { Placed } from "../settings/sections/plugins";
import { Step, type StepProps } from "./step";

const SIGN_IN: Record<string, [name: string, hint: string]> = {
  "single-user": ["None", "Only this computer can open Studio. studio.yaml can add accounts."],
  local: ["Studio Passwords", "Add other people in Administration › Users."],
  oidc: ["Single Sign-On", "Other people join as they first sign in."],
};

/** Who is setting Studio up, and how people get in. */
export function AccountStep(props: StepProps) {
  const me = useMe();
  const deployment = useDeployment();
  const signIn = () => SIGN_IN[deployment.data?.signIn ?? "single-user"]!;
  return (
    <Step
      title="Your Account"
      hint="You run this Studio. Every choice here can change later in Administration."
      action="Continue"
      onAction={props.next}
    >
      <Group>
        <Row label="Name">
          <span class="truncate text-sm text-muted">{me.data?.name}</span>
        </Row>
        <Row label="Access" hint="Full access, including Studio's settings and accounts.">
          <span class="text-sm text-muted">Administrator</span>
        </Row>
        <Row label="Sign-In" hint={signIn()[1]}>
          <span class="text-sm text-muted">{signIn()[0]}</span>
        </Row>
        <Row label="Address">
          <span class="truncate text-sm text-muted">{deployment.data?.publicUrl}</span>
        </Row>
      </Group>
    </Step>
  );
}

/** The settings a new Studio leaves unset though Radiance may serve a model for them. */
const PICKED = ["models.embedding", "models.vision"];

/** What new work and Studio itself use, of the models Radiance serves; a new Studio starts with one picked for each. */
export function ModelsStep(props: StepProps) {
  const me = useMe();
  const models = useModels();
  const work = useStudioDefaults();
  const saveWork = useSaveWorkDefaults();
  const settings = useAppSettings();
  const save = useSaveSetting();
  const choices = useSettingChoices(() => settings.data ?? []);
  // One picked for each left unset, shown at once and saved with Continue.
  const [changed, setChanged] = createSignal<Record<string, string | null>>({});
  const held = createMemo(() =>
    Object.fromEntries(
      PICKED.flatMap((key) => {
        if (!me.data?.setup || !settings.data?.some((s) => s.key === key && !s.source)) return [];
        const value =
          key in changed() ? changed()[key] : firstReady(choices().models.get(key) ?? [])?.id;
        return value === undefined ? [] : [[key, value]];
      }),
    ),
  );
  const next = async () => {
    // One at a time, as each answers with the whole list.
    for (const [key, value] of Object.entries(held())) if (value) await save.mutate({ key, value });
    props.next();
  };
  return (
    <Step
      title="Choose Models"
      hint="These are what Radiance serves, with a model picked for each job."
      back={props.back}
      action="Continue"
      pending={save.isPending}
      onAction={() => void next().catch(noop)}
    >
      <Show when={models.isSuccess && models.data?.length} fallback={<NothingYet label="Models" />}>
        <Show when={work.data}>
          {(w) => (
            <Group title="New Work">
              <DefaultRows
                modelsOnly
                value={w()}
                onChange={(patch) => saveWork.mutate({ ...w(), ...patch })}
              />
            </Group>
          )}
        </Show>
        <Placed
          section="assistant"
          groupOf={() => "Assistant"}
          held={{
            values: held(),
            set: (key, value) => setChanged((c) => ({ ...c, [key]: value })),
          }}
        />
      </Show>
    </Step>
  );
}

/** Which plugins run, as Administration › Plugins shows them; going on restarts Studio where one changed. */
export function PluginsStep(props: StepProps) {
  const settings = useAppSettings();
  const apply = useApplySettings();
  const waiting = () => !!settings.data?.some((s) => s.restart);
  const next = async () => {
    if (!waiting()) return props.next();
    await apply.mutate();
    props.next();
    // The pages and events of the plugins that now run load with the page.
    setTimeout(() => location.reload());
  };
  return (
    <Step
      title="Choose Plugins"
      hint="Each adds a part to Studio. Changes apply as Studio restarts, which takes a few seconds."
      back={props.back}
      action={waiting() ? "Restart & Continue" : "Continue"}
      pending={apply.isPending}
      onAction={() => void next().catch(reportError)}
      onSkip={waiting() ? props.next : undefined}
    >
      <Placed section="plugins" />
    </Step>
  );
}
