// The jobs that make a character's reference pictures, which Studio builds: an edit of a picture of
// them, else a picture from the description alone.
import { createEffect } from "solid-js";

import { useItemChoices } from "../../app/items/item-choices";
import { automaticEditor } from "../../app/items/item-models";
import { ROLES, type Role } from "../../app/openers/characters";
import { canRun, firstReady } from "../../data/models/models";
import { reportError } from "../../queries/client/client";
import { useJobs } from "../../queries/jobs/job-batch";
import { useMediaModels, type MediaModel } from "../../queries/models/models";
import { useWorkDefaults } from "../../queries/models/work";
import { change, fault, making, nextUp, place, track, type Making, without } from "./making";
import { faultOf, makePicture } from "./queries";

const takesPictures = (m: MediaModel) => !!m.caps.edit || (m.caps.references ?? 0) > 0;
/** Whether there is a picture of them to make the others from. */
const pictured = (m: Making) => !!(m.source || m.pictures.face || m.pictures.body);

/** Looks at a picture just made. Without an answer nothing is said of it. */
const look = ({ run, appearance }: Making, role: Role, id: number) =>
  void faultOf(id, role, appearance).then(
    (found) => found && fault(run, id, found),
    () => {},
  );

/** `looks` is whether the person may have a model look at what is made. */
export function useCards(looks: () => boolean) {
  const models = useMediaModels(),
    choices = useItemChoices(),
    work = useWorkDefaults();
  const usable = () => models.loaded("image").filter(canRun);
  const editor = () => {
    const editors = usable().filter((m) => m.caps.edit);
    return (
      editors.find((m) => m.id === choices.editChoice()) ?? automaticEditor(editors, undefined)
    );
  };
  const maker = () =>
    usable().find((m) => work.isSuccess && m.id === work.data.imageModel) ?? firstReady(usable());
  const fromPicture = () => editor() ?? usable().find(takesPictures);
  /** What Automatic comes to: what makes a card from their picture, else from the description. */
  const automatic = (m: Making) => (pictured(m) ? fromPicture() : undefined) ?? maker();
  /** What makes a card now: the model picked where it can, else an editor (or reference-capable model) from a picture, falling back to maker with an appearance prompt. */
  const modelFor = (m: Making) => {
    const picked = usable().find((x) => x.id === m.model);
    const written = m.appearance.trim() ? (picked ?? maker()) : undefined;
    if (!pictured(m)) return written;
    return picked && takesPictures(picked) ? picked : (fromPicture() ?? written);
  };
  const make = (role: Role) => {
    const m = without(making()!, role),
      model = modelFor(m) ?? modelFor(making()!)!;
    track(m.run, role, 0);
    void makePicture({
      id: m.id,
      appearance: m.appearance,
      body: m.pictures.body || undefined,
      face: m.pictures.face || undefined,
      model: model.id,
      name: m.name,
      provider: model.cloud ? "cloud" : "radiance",
      role,
      run: m.run,
      source: m.source || undefined,
    }).then(
      (job) => track(m.run, role, job.id),
      (error: unknown) => {
        track(m.run, role);
        reportError(error);
      },
    );
  };

  const asked = () => ROLES.filter(({ role }) => making()?.jobs[role]);
  const jobs = useJobs(() => asked().map(({ role }) => making()!.jobs[role]!));
  const jobOf = (role: Role) => jobs.list()[asked().findIndex((r) => r.role === role)];
  // A finished card takes its place; a stopped one leaves what was there.
  createEffect(
    () =>
      asked().flatMap(({ role }) => {
        const job = jobOf(role);
        return job?.status === "done" || job?.status === "cancelled"
          ? [{ role, id: job.status === "done" ? job.results?.[0]?.id : undefined }]
          : [];
      }),
    (over) => {
      for (const { role, id } of over) {
        if (id) {
          place(role, id);
          if (looks()) look(making()!, role, id);
        } else track(making()!.run, role);
      }
    },
  );
  const running = (role: Role) =>
    making()?.jobs[role] !== undefined &&
    !["failed", "done", "cancelled"].includes(jobOf(role)?.status ?? "");
  const can = () => !!modelFor(making()!);
  const missing = () => {
    const m = making()!;
    return ROLES.filter(
      ({ role, byHand }) =>
        !byHand && !m.pictures[role] && !m.queue.includes(role) && !running(role) && can(),
    );
  };
  createEffect(
    () => {
      const m = making();
      return m ? nextUp(m, running) : [];
    },
    (roles) => {
      for (const role of roles)
        if (can()) make(role);
        else track(making()!.run, role);
    },
  );
  return {
    automatic,
    make,
    can,
    models: usable,
    missing,
    /** Makes every missing picture but those made by hand, each from those before it. */
    makeAll: () => change({ queue: [...making()!.queue, ...missing().map(({ role }) => role)] }),
    jobOf,
    running,
    busy: () => ROLES.some(({ role }) => running(role)),
  };
}
