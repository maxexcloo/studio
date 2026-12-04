import { Button, State } from "@/kit";

import { type Dream, WARM_UP } from "./engine";

type NoticeProps = {
  dream: Dream;
  /** "page" when nothing is left to rate; "inline" over the card stream otherwise. */
  variant: "inline" | "page";
};

/** Explains every state Dream can be in, what happens next and the one thing to do about it. */
export function Notice({ dream, variant }: NoticeProps) {
  const left = dream.queue.length;
  const ready = left
    ? ` ${left} ${left === 1 ? "piece is" : "pieces are"} still here to rate.`
    : "";
  switch (dream.state) {
    case "paused":
      return (
        <State
          action={
            <Button onPress={dream.resume} variant="primary">
              Resume
            </Button>
          }
          description={`Nothing new is made or counted against today’s limit while paused.${ready}`}
          kind="paused"
          title="Dream Is Paused"
          variant={variant}
        />
      );
    case "quota":
      return (
        <State
          action={<Button onPress={dream.raiseLimit}>Raise Limit</Button>}
          description={`All ${dream.limit} of today’s pieces are made; more start at 4:00.${ready}`}
          kind="empty"
          title="Today’s Limit Reached"
          variant={variant}
        />
      );
    case "failed":
      return (
        <State
          action={<Button onPress={dream.resume}>Retry</Button>}
          description={`Radiance stopped responding, so the next piece wasn’t made. Dream retries by itself in a minute; your verdicts are safe.${ready}`}
          kind="failed"
          title="Couldn’t Make the Next Piece"
          variant={variant}
        />
      );
    case "offline":
      return (
        <State
          description={`Verdicts wait on this device and sync when you’re back online; Dream resumes then.${ready}`}
          kind="offline"
          title="You’re Offline"
          variant={variant}
        />
      );
    case "dreaming":
      if (variant === "inline") return null;
      return dream.learnt < WARM_UP ? (
        <State
          description={`Studio is making a first few pieces in different styles. After ${WARM_UP} verdicts it narrows in on what you keep and starts exploring.`}
          kind="loading"
          title="Learning Your Taste"
        />
      ) : (
        <State
          description={`${dream.phase}. The next piece arrives in a moment; Dream keeps a few ready ahead of you.`}
          kind="loading"
          title="Dreaming the Next One"
        />
      );
  }
}
