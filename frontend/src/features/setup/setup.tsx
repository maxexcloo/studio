import { useLocation, useNavigate, useParams } from "@solidjs/router";
import { Dynamic } from "@solidjs/web";
import { X } from "lucide";
import { createEffect, createSignal, Loading, onCleanup, Show } from "solid-js";

import { Guard } from "../../app/pages/guard";
import { beneath } from "../../app/pages/pages";
import { leave, pushEntry } from "../../lib/history/back";
import { useShortcuts } from "../../lib/keys/shortcuts";
import { isAdmin, useMe } from "../../queries/account/settings";
import { reportError } from "../../queries/client/client";
import { Button } from "../../ui/buttons/button";
import { closeScreen, Screen } from "../../ui/layers/screen";
import { LoadingState } from "../../ui/marks/empty";
import { Icon } from "../../ui/marks/icon";
import { Progress } from "../../ui/marks/progress";
import { NoticeSlot } from "../../ui/notices/notice-slot";
import { AccountStep, ModelsStep, PluginsStep } from "./choices";
import { PictureStep } from "./picture";
import { finishSetup } from "./queries";
import { RadianceStep } from "./radiance";
import type { StepDirection, StepProps } from "./step";

const STEPS = [
  { id: "account", view: AccountStep },
  { id: "radiance", view: RadianceStep },
  { id: "models", view: ModelsStep },
  { id: "plugins", view: PluginsStep },
  { id: "picture", view: PictureStep },
];

/**
 * The setup steps: a full screen for administrators that opens by itself on a new Studio, until
 * closed or finished, and from Administration › Upkeep. Each step has its address, so Back steps back.
 */
export default function Setup() {
  const me = useMe();
  const params = useParams<{ step?: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const [closing, setClosing] = createSignal(false);
  const [direction, setDirection] = createSignal<StepDirection>("forward");
  let previous = 0;
  let then: string | undefined;
  createEffect(
    () => me.data && !isAdmin(me),
    (other) => void (other && navigate("/images", { replace: true })),
  );
  const at = () =>
    Math.max(
      0,
      STEPS.findIndex((s) => s.id === params.step),
    );
  createEffect(
    () => at(),
    (index) => {
      if (index !== previous) {
        setDirection(index < previous ? "back" : "forward");
        previous = index;
      }
    },
  );
  // Closing goes back past every step taken, so Back never opens a finished one.
  createEffect(
    () => closing() && location.pathname.startsWith("/setup") && location.pathname,
    (path) => void (path && leave(() => navigate(beneath(), { replace: true }))),
  );
  onCleanup(() => {
    const to = then;
    if (to) setTimeout(() => window.location.pathname !== to && navigate(to));
  });
  /** Closes the steps, for good on a new Studio, onto a page or where they were opened from. */
  const close = async (to?: string) => {
    try {
      if (me.data?.setup) await finishSetup();
    } catch (e) {
      return reportError(e);
    }
    then = to;
    closeScreen(() => setClosing(true));
  };
  const step: StepProps = {
    back: () => {
      setDirection("back");
      navigate(`/setup/${STEPS[at() - 1]!.id}`, { replace: true });
    },
    next: () => {
      setDirection("forward");
      navigate(`/setup/${STEPS[at() + 1]!.id}`);
    },
    reloadNext: () => {
      pushEntry(
        { _depth: (window.history.state?._depth ?? 0) + 1 },
        `/setup/${STEPS[at() + 1]!.id}`,
      );
      window.location.reload();
    },
    close,
  };
  // Holds back the keys of the page beneath.
  useShortcuts("Setup", []);
  return (
    <Screen
      label="Set Up Studio"
      routed
      preventScroll={false}
      onClose={() => void close()}
      class="top-(--vvtop)! bottom-auto! h-(--visual-viewport-height)"
    >
      <Show when={!closing()}>
        <header class="shrink-0">
          <div class="flex items-center gap-2 py-2 ps-4 pe-2 md:px-4">
            <NoticeSlot class="flex-1">
              <h1 class="page-title">Set Up Studio</h1>
              <span class="flex-1 text-sm text-muted tabular-nums">
                {at() + 1} of {STEPS.length}
              </span>
            </NoticeSlot>
            <Button variant="ghost" label="Close" onClick={() => void close()}>
              <Icon of={X} />
            </Button>
          </div>
          <Progress
            class="pt-0!"
            label={`Step ${at() + 1} of ${STEPS.length}`}
            value={((at() + 1) / STEPS.length) * 100}
          />
        </header>
        <Guard what="this step">
          <Loading fallback={<LoadingState label="Loading" />}>
            <Dynamic
              component={STEPS[at()]!.view}
              {...step}
              direction={direction()}
              back={at() ? () => leave(step.back!) : undefined}
            />
          </Loading>
        </Guard>
      </Show>
    </Screen>
  );
}
