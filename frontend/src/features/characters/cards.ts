// The jobs that make a character's reference pictures: an edit of a picture of them, else a
// picture from the description alone.
import { createEffect } from "solid-js";

import { canRun, firstReady } from "../../data/models";
import { useCharacterCards } from "../../queries/characters";
import { useJobs } from "../../queries/job-batch";
import { useSubmit } from "../../queries/jobs";
import { useMediaModels, type MediaModel } from "../../queries/models";
import { useWorkDefaults } from "../../queries/settings";
import { OFF } from "../composer/enhance";
import { dimensions, usualPixels } from "../composer/profile";
import { useItemChoices } from "../gallery/item-jobs";
import { automaticEditor } from "../gallery/item-models";
import { change, making, nextUp, place, ROLES, track, type Making, type Role } from "./making";

const takesPictures = (m: MediaModel) => !!m.caps.edit || (m.caps.references ?? 0) > 0;
/** The most pictures of the person one card is made from: more only blur who they are. */
const SOURCES = 2;

/** The pictures of them a card is made from: their face, their body, then the one they started from, which leads for the face. */
const sourcesOf = (m: Making, role: Role) => {
  const { face, body } = m.pictures;
  const known = (role === "face" ? [m.source, face, body] : [face, body, m.source]).filter(
    (id) => !!id,
  ) as number[];
  const others = known.filter((id) => id === m.source || id !== m.pictures[role]);
  return [...new Set(others.length ? others : known)].slice(0, SOURCES);
};

export function useCards() {
  const cards = useCharacterCards(),
    models = useMediaModels(),
    choices = useItemChoices(),
    submit = useSubmit(),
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
  const cardOf = (role: Role) =>
    cards.isSuccess ? cards.data.cards?.find((c) => c.role === role) : undefined;
  /** What makes a card now: the model picked where it can, else an editor (or reference-capable model) from a picture, falling back to maker with an appearance prompt. */
  const modelFor = (m: Making, role: Role) => {
    if (!cardOf(role)) return undefined;
    const picked = usable().find((x) => x.id === m.model);
    const written = m.appearance.trim() ? (picked ?? maker()) : undefined;
    if (!sourcesOf(m, role).length) return written;
    return picked && takesPictures(picked)
      ? picked
      : (editor() ?? usable().find(takesPictures) ?? written);
  };
  const make = (role: Role) => {
    const m = making()!,
      model = modelFor(m, role)!,
      card = cardOf(role)!,
      sources = takesPictures(model) ? sourcesOf(m, role).slice(0, model.caps.references || 1) : [];
    track(m.run, role, 0);
    const size = dimensions(card.aspect, usualPixels("image", model.caps), model.caps);
    void submit
      .mutate({
        kind: "image",
        model: model.id,
        provider: model.cloud ? "cloud" : "radiance",
        ...(sources[0] && { parentId: sources[0], action: "edit" }),
        run: m.run,
        title: m.name.trim() || "New Character",
        request: {
          prompt: [m.appearance.trim(), sources[0] && cards.data!.keep, card.prompt]
            .filter(Boolean)
            .join("\n\n"),
          count: 1,
          size: `${size.w}x${size.h}`,
          enhance: OFF,
          enhanceAddOns: [],
          references: sources.length ? sources.map((id) => ({ id, role: "reference" })) : undefined,
        },
      })
      .then(
        (job) => track(m.run, role, job.id),
        () => track(m.run, role),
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
        if (id) place(role, id);
        else track(making()!.run, role);
      }
    },
  );
  const running = (role: Role) =>
    making()?.jobs[role] !== undefined &&
    !["failed", "done", "cancelled"].includes(jobOf(role)?.status ?? "");
  const can = (role: Role) => !!modelFor(making()!, role);
  const missing = () => {
    const m = making()!;
    return ROLES.filter(
      ({ role }) => !m.pictures[role] && !m.queue.includes(role) && !running(role) && can(role),
    );
  };
  createEffect(
    () => {
      const m = making();
      return m ? nextUp(m, running) : [];
    },
    (roles) => {
      for (const role of roles)
        if (can(role)) make(role);
        else track(making()!.run, role);
    },
  );
  return {
    ready: () => cards.isSuccess && !!usable().length,
    make,
    can,
    models: usable,
    missing,
    /** Makes every missing picture, each from those before it. */
    makeAll: () => change({ queue: [...making()!.queue, ...missing().map(({ role }) => role)] }),
    jobOf,
    running,
    busy: () => ROLES.some(({ role }) => running(role)),
  };
}
