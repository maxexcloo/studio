import { ACTIONS, actionProps, Button, IconButton, State } from "@/kit";

import { type Dream, WARM_UP } from "./engine";

export type NoticeCopy = { description: string; title: string };

/** One line on what Dream is doing now, for a status bar or header. */
export function summary(dream: Dream) {
  return {
    dreaming: dream.phase,
    failed: "Couldn’t make the next piece; retrying soon",
    offline: "Offline; verdicts wait on this device",
    paused: "Paused; nothing new is made",
    quota: "Today’s limit reached; more at 4:00",
  }[dream.state];
}

/** Pauses Dream while it runs and resumes it while paused. */
export function RunButton({ dream, tone }: { dream: Dream; tone?: "media" }) {
  const paused = dream.state === "paused";
  return (
    <IconButton
      {...actionProps(paused ? "resume" : "pause")}
      onPress={paused ? dream.resume : dream.pause}
      tone={tone}
    />
  );
}

/** The one thing to do about Dream's state, if anything. */
export function StateAction({ dream }: { dream: Dream }) {
  switch (dream.state) {
    case "paused":
      return (
        <Button icon={ACTIONS.resume.icon} onPress={dream.resume} variant="primary">
          {ACTIONS.resume.label}
        </Button>
      );
    case "quota":
      return (
        <Button icon={ACTIONS.raiseLimit.icon} onPress={dream.raiseLimit}>
          {ACTIONS.raiseLimit.label}
        </Button>
      );
    case "failed":
      return (
        <Button icon={ACTIONS.retry.icon} onPress={dream.resume}>
          {ACTIONS.retry.label}
        </Button>
      );
    default:
      return null;
  }
}

type NoticeProps = {
  dream: Dream;
  /** Replaces the paused copy where pausing means something else, such as an auto mode off. */
  paused?: NoticeCopy;
};

/** Where the stream ends: every state Dream can be in, what happens next and what to do. */
export function Notice({ dream, paused }: NoticeProps) {
  const left = dream.ahead;
  const ready = left
    ? ` ${left} ${left === 1 ? "piece is" : "pieces are"} still waiting to be rated.`
    : "";
  const action = <StateAction dream={dream} />;
  switch (dream.state) {
    case "paused":
      return (
        <State
          action={action}
          description={`${paused?.description ?? "Nothing new is made or counted against today’s limit while paused."}${ready}`}
          kind="paused"
          title={paused?.title ?? "Dream Is Paused"}
        />
      );
    case "quota":
      return (
        <State
          action={action}
          description={`All ${dream.limit} of today’s pieces are made; more start at 4:00.${ready}`}
          kind="empty"
          title="Today’s Limit Reached"
        />
      );
    case "failed":
      return (
        <State
          action={action}
          description={`Radiance stopped responding, so the next piece wasn’t made. Dream retries by itself in a minute; your verdicts are safe.${ready}`}
          kind="failed"
          title="Couldn’t Make the Next Piece"
        />
      );
    case "offline":
      return (
        <State
          description={`Verdicts wait on this device and sync when you’re back online; Dream resumes then.${ready}`}
          kind="offline"
          title="You’re Offline"
        />
      );
    case "dreaming":
      if (!dream.making) {
        return (
          <State
            description="Dream keeps a few unrated pieces ready and makes more as you rate them."
            kind="empty"
            title="Rate These for More"
          />
        );
      }
      return dream.learnt < WARM_UP ? (
        <State
          description={`Studio is making a first few pieces in different styles. After ${WARM_UP} verdicts it narrows in on what you keep and starts exploring.`}
          kind="loading"
          title="Learning Your Taste"
        />
      ) : (
        <State
          description={`${dream.phase}. The next piece appears here in a moment; Dream keeps a few unrated ones ready.`}
          kind="loading"
          title="Dreaming More for You"
        />
      );
  }
}
