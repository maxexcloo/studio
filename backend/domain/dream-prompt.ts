import {
  type ResultContext,
  cardKinds,
  composePrompt,
  maxCardDescription,
  maxCardName,
} from "../../shared/characters.ts";
import type { DreamInputs, DreamLikedPrompt } from "../../shared/dream.ts";
import type { ProjectContent } from "../../shared/projects.ts";
import { maxPromptCharacters } from "../../shared/queue.ts";
import { menuBrief } from "../../shared/suggestions.ts";
import { replyTitle, titleRule } from "../../shared/titles.ts";
import { promptInstruction } from "../prompt-instructions.js";
import {
  boilerplate,
  clean,
  cooledMotifs,
  direction,
  freshConceptProblem,
  ideaMotifs,
  namedMotif,
  normalised,
  phraseWords,
  promptBody,
  recentOpenings,
  recentPromptCharacters,
  subjectOf,
} from "./dream-concepts.ts";
import type { PromptWriter, WrittenPrompt } from "./queue.ts";
import type { PromptWriter as TextWriter } from "./taste.ts";
import {
  americanEnglish,
  australianEnglish,
  contentRule,
  keepDescriptions,
  precedence,
  standalonePrompt,
  writerGuide,
} from "./writing-standard.ts";

/**
 * What a continued idea changes of its seed, the axes taking turns, as a chat varies one thing at
 * a time.
 */
export const continueAxes: Record<string, string> = {
  scene: "the scene: where it is set and what surrounds the subject",
  outfit: "the outfit: what the people wear",
  pose: "the pose: how the subject stands, sits or moves",
  lens: "the framing: the camera's angle, distance, and the space around the subject",
  action: "the action: what the subject is doing and its immediate visible consequence",
};
const uncensoredTheme = () => promptInstruction("dream-extended");
/** Image and video models overdo expressions; Dream asks for natural ones unless taste says otherwise. */
export const naturalFaces = () => promptInstruction("dream-expressions");
export const likedExampleCharacters = 600;
const writerHistory = { subjects: 30, prompts: 10, characters: 320, openings: 12 };
const loraLine = (loras: string[]) =>
  `It loads these LoRAs; frame and dress the shot so what each one changes stays clearly visible: ${loras.join("; ")}`;
const visualDirections = [
  "Lead with an action and its immediate visible consequence.",
  "Compose around the setting, with distinct foreground and background planes.",
  "Build the scene around a particular interaction between the subject and the world around them.",
  "Choose a viewpoint and distance that give the subject a distinct silhouette and position in the frame.",
  "Use a distinctive lighting situation that shapes what happens in the scene.",
  "Use a visual treatment suited to the subject, preserving a medium already required.",
];
/** A single history keyed by the given wording. Keep observations and verdicts distinct. */
function recentIdeas(
  recent: string[],
  subjects: string[],
  promptCount: number,
  avoid: string[],
  examples: string[],
  showOpenings: boolean,
) {
  const aligned = recent.length === subjects.length;
  const titles = new Set(avoid.map(normalised));
  const common = boilerplate(recent);
  const details = new Set(
    examples.map((prompt) =>
      normalised(clean(promptBody(prompt, common), writerHistory.characters)),
    ),
  );
  const rows: string[] = [];
  for (let index = 0; index < writerHistory.subjects; index++) {
    const subject = subjects[index];
    const prompt = index < promptCount ? recent[index] : undefined;
    if (!subject && !prompt) break;
    const title = subject && !titles.has(normalised(subject)) ? subject : "";
    const body = prompt ? clean(promptBody(prompt, common), writerHistory.characters) : "";
    const detail = body && !details.has(normalised(body)) ? body : "";
    if (title) titles.add(normalised(title));
    if (detail) details.add(normalised(detail));
    if (title && detail && aligned)
      rows.push(normalised(detail).startsWith(normalised(title)) ? detail : `${title}: ${detail}`);
    else rows.push(...[title, detail].filter(Boolean));
  }
  const openings = showOpenings
    ? recentOpenings(recent, writerHistory.openings).filter(
        (opening) => ![...details].some((detail) => detail.startsWith(normalised(opening))),
      )
    : [];
  return [
    ...(rows.length
      ? ["Recent Dream ideas to avoid repeating:", ...rows.map((row) => `- ${row}`)]
      : []),
    ...(openings.length ? [`Other openings to vary: ${openings.join(" | ")}`] : []),
  ];
}

/** Keep evidence only where the finished prompt names and describes the subject. */
function quotedCards(value: unknown, prompt: string) {
  if (!value || typeof value !== "object") return;
  const source = ` ${phraseWords(prompt)} `;
  const context: ResultContext = {};
  for (const { name: kind } of Object.values(cardKinds)) {
    const offered = (value as Record<string, unknown>)[kind];
    if (!offered || typeof offered !== "object") continue;
    const card = offered as Record<string, unknown>;
    const name = clean(card.name, maxCardName + 1);
    const description = clean(card.description, maxCardDescription + 1);
    const label = phraseWords(name);
    const detail = phraseWords(description);
    if (
      label &&
      detail.split(" ").length >= 3 &&
      label !== detail &&
      name.length <= maxCardName &&
      description.length <= maxCardDescription &&
      source.includes(` ${label} `) &&
      source.includes(` ${detail} `)
    )
      context[kind] = { name, description };
  }
  return Object.keys(context).length ? context : undefined;
}

/** The assistant gateway (assistant.js): its models and a chat that returns the reply and its reasoning apart. */
export interface DreamWriter {
  model(call: string, explicit: boolean, writer: TextWriter): Promise<string>;
  chat(request: {
    model: string;
    /** The call type, which sets its `reasoning_effort` (assistant.js `reasoningEfforts`). */
    call: string;
    messages: { role: "system" | "user"; content: string }[];
    temperature?: number;
    maxTokens?: number;
    timeout?: number;
    signal?: AbortSignal;
    onThinking?(piece: string): void;
    onDelta?(piece: string): void;
  }): Promise<{ text: string; thinking?: string }>;
}
/** What a Dream job asks its writing stage for (`input.writing`). */
export interface DreamWriting {
  kind: "dream";
  uncensored?: boolean;
  loras?: string[];
  /** A comparison's other wording: the same idea as this prompt, worded differently. */
  reword?: string;
  /** More Like This: the prompt of the result the person asked for more like. */
  like?: string;
  /** An import's or Inspiration image's prompt to adapt. */
  inspiration?: string;
  /** What the idea explores, which leads its why line ("Trying Qwen for the first time"). */
  note?: string;
  /** A fresh concept, including ideas also trying a profile or LoRA. */
  explore?: true;
  /** A liked caption tag for an exploited idea to feature. */
  feature?: string;
  /** The project whose brief the idea follows. */
  project?: string;
  /** The project cards selected when the job was queued. */
  pins?: ProjectContent["cards"];
  /** A proposed project (domain/inbox.ts), by the proposal's id, whose brief a sample follows. */
  draft?: string;
  /** A prompt to continue, changing only `vary` (a `continueAxes` key) or a series' place and time. */
  seed?: string;
  vary?: string;
  /** A series' next result, following `seed`: its set, place and time of night or day (DreamSeries). */
  series?: {
    id: string;
    place: string;
    night: string;
    index: number;
    length: number;
  };
}
interface DreamPromptContext {
  media: "image" | "video";
  modelLabel: string;
  guide: unknown;
  uncensored: boolean;
  visualDraw: number;
  pinnedContext: ResultContext;
  projectName?: string;
  brief: readonly (readonly [label: string, value: string | undefined])[];
  projectIdeas: string[];
  notes: string[];
  shots: string[];
  taste: { on: boolean; guidance: string; prefer: string; learnt: string };
  exclusions: string[];
  avoid: string[];
  drawnLikes: string[];
  drawnStyles: string[];
  recent: string[];
  subjects: string[];
  similar: { title?: string; prompt?: string }[];
  fixed: string;
  forbidden: string[];
  paused: string[];
  initialMotifs?: string[][];
  currentMotifs(): string[][] | undefined;
  concept(options: { newConcept: boolean; cooling: string[] }): Promise<{
    likedPrompts: { link: DreamLikedPrompt; prompt: string; caption: string }[];
    openCards: { label: string; name: string; description: string }[];
    repeats: string[];
    observations: string[];
    passed: string[];
  }>;
}

export async function writeDreamPrompt({
  writer,
  textWriter,
  request,
  progress: { signal, onThinking, onDelta },
  context,
}: {
  writer: DreamWriter;
  textWriter: TextWriter;
  request: DreamWriting;
  progress: Parameters<PromptWriter>[1];
  context(): DreamPromptContext;
}): Promise<{ written: WrittenPrompt; idea: string; conceptMotifs?: string[] }> {
  const model = await writer.model("dream", false, textWriter);
  const {
    media,
    modelLabel,
    guide: promptingGuide,
    uncensored,
    pinnedContext,
    visualDraw,
    projectName,
    brief,
    projectIdeas,
    notes,
    shots,
    taste,
    exclusions,
    avoid,
    drawnLikes,
    drawnStyles,
    recent,
    subjects,
    similar,
    fixed,
    forbidden,
    paused,
    initialMotifs,
    currentMotifs,
    concept,
  } = context();
  const { loras = [], reword, like, inspiration, note, seed, vary, series } = request;
  const pinnedPrompt = composePrompt({
    character: pinnedContext.character?.description,
    outfit: pinnedContext.outfit?.description,
    scene: pinnedContext.scene?.description,
  });
  const guide = `Prompting guide: ${writerGuide(promptingGuide) || "(none)"}`;
  const contentTaste = [
    ...(exclusions.length ? [`Exclude, with anything equivalent: ${exclusions.join(", ")}`] : []),
    ...(avoid.length ? [`Avoids: ${avoid.join(", ")}`] : []),
    ...(drawnLikes.length ? [`Likes: ${drawnLikes.join(", ")}`] : []),
    ...(drawnStyles.length ? [`Preferred Styles: ${drawnStyles.join(", ")}`] : []),
  ];
  const own = [
    taste.guidance && `Their guidance: ${taste.guidance}`,
    taste.prefer && `Their preferences: ${taste.prefer}`,
  ].filter((line): line is string => Boolean(line));
  const rulesRule = own.length
    ? [
        "Keep to their guidance and preferences: never break a limit they set, and vary everything they leave open.",
      ]
    : [];
  const ruleLines = own;
  const writingRules = [precedence, keepDescriptions(), standalonePrompt()];
  const briefLines = brief.length
    ? [`Project brief (${projectName}):`, ...brief.map(([label, value]) => `- ${label}: ${value}`)]
    : [];
  const projectIdeaLines =
    brief.length && projectIdeas.length
      ? [
          "The project's recent ideas:",
          ...new Set(projectIdeas.map((idea) => `- ${clean(idea, writerHistory.characters)}`)),
        ]
      : [];
  const noteLines = notes.length
    ? [
        "Notes from their chats, as background only (never over their preferences, guidance or the brief; use what fits, ignore the rest):",
        ...notes.map((note) => `- ${note}`),
      ]
    : [];
  const collectCards = media === "image" && !reword;
  const replyShape = `"prompt": "<the prompt>", "why": "<at most 15 words on which of their tastes it draws on>", "title": "<${titleRule}>", "brief": "<one concrete line of about 40 characters, adding a detail the title leaves out>"`;
  const language = `Write "why", "title" and "brief" in ${australianEnglish}; only "prompt" uses American English.`;
  const reply = `Reply with JSON only: {${replyShape}}. ${language}`;
  let messages: { role: "system" | "user"; content: string }[];
  let likedUsed: DreamLikedPrompt[] = [];
  const noveltyPrompts = [...recent];
  const newConcept = media === "image" && !like && !seed && !series && !reword && !shots.length;
  const cooling = newConcept
    ? cooledMotifs({ motifs: initialMotifs }, fixed, forbidden, paused)
    : [];
  const conceptReply = `Reply with JSON only: {${replyShape}, "motifs": ["short labels for optional settings, props, actions and styles"]}. ${language}`;
  if (series)
    messages = [
      {
        role: "system",
        content: promptInstruction("dream-series", {
          resultNumber: series.index + 1,
          resultCount: series.length,
          model: modelLabel,
          writingRules: writingRules.join("\n"),
          userRules: rulesRule.join("\n"),
          expressions: naturalFaces(),
          extendedThemes: uncensored ? `Theme: ${uncensoredTheme()}` : "Keep it safe for work.",
          contentRule: contentRule(Boolean(uncensored)),
          americanEnglish,
          reply,
          guide,
        }),
      },
      {
        role: "user",
        content: [
          `Seed prompt: ${seed}`,
          ...(loras.length ? [loraLine(loras)] : []),
          ...ruleLines,
          `Place: ${series.place}`,
          `Time: ${series.night}`,
          "Results so far:",
          ...(shots.length ? shots.map((shot) => `- ${clean(shot, 300)}`) : ["(none yet)"]),
        ].join("\n"),
      },
    ];
  else if ((seed && vary) || shots.length)
    messages = [
      {
        role: "system",
        content: promptInstruction("dream-continue", {
          media,
          model: modelLabel,
          writingRules: writingRules.join("\n"),
          variation: shots.length
            ? "the visible action and its camera composition"
            : continueAxes[vary!],
          brief: (brief.length ? [promptInstruction("continue-project-brief")] : []).join("\n"),
          userRules: rulesRule.join("\n"),
          expressions: naturalFaces(),
          extendedThemes: uncensored ? `Theme: ${uncensoredTheme()}` : "Keep it safe for work.",
          contentRule: contentRule(Boolean(uncensored)),
          americanEnglish,
          reply,
          guide,
        }),
      },
      {
        role: "user",
        content: [
          ...briefLines,
          ...projectIdeaLines,
          ...ruleLines,
          ...noteLines,
          `Seed prompt: ${shots[0] || seed}`,
          ...(shots.length > 1
            ? [
                "Other shots already in the series:",
                ...shots.slice(1).map((shot) => `- ${clean(shot, 300)}`),
              ]
            : []),
          ...(loras.length ? [loraLine(loras)] : []),
        ].join("\n"),
      },
    ];
  else if (reword)
    messages = [
      {
        role: "system",
        content: promptInstruction("dream-reword", {
          australianEnglish,
          media,
          model: modelLabel,
          writingRules: writingRules.join("\n"),
          americanEnglish,
          guide,
        }),
      },
      { role: "user", content: `Prompt: ${reword}` },
    ];
  else {
    const { likedPrompts, openCards, repeats, observations, passed } = await concept({
      newConcept,
      cooling,
    });
    likedUsed = likedPrompts.map(({ link }) => link);
    const liked = likedPrompts.map(({ prompt }) => prompt);
    const rendered = "\n  Rendered: ";
    const examples = likedPrompts.map(({ prompt, caption }) =>
      caption
        ? `${clean(prompt, likedExampleCharacters - rendered.length - caption.length)}${rendered}${caption}`
        : prompt,
    );
    const variedConcept = like ? undefined : direction(request, Boolean(brief.length), taste.on);
    noveltyPrompts.push(...liked);
    if (newConcept && inspiration) noveltyPrompts.push(clean(inspiration, recentPromptCharacters));
    noveltyPrompts.push(...similar.map((item) => clean(item.prompt, 300)));
    const tooSimilar = [
      ...new Set(similar.map((item) => subjectOf(item.title, item.prompt))),
    ].filter(Boolean);
    const disliked = [...new Set(passed)].filter(
      (subject) => !tooSimilar.some((item) => normalised(item) === normalised(subject)),
    );
    const history = like
      ? []
      : recentIdeas(
          recent,
          subjects,
          writerHistory.prompts - observations.length,
          [...disliked, ...tooSimilar],
          liked,
          newConcept && !brief.length,
        );
    messages = [
      {
        role: "system",
        content: promptInstruction("dream-concept", {
          media,
          model: modelLabel,
          writingRules: writingRules.join("\n"),
          userRules: rulesRule.join("\n"),
          brief: (brief.length ? [promptInstruction("new-project-idea")] : []).join("\n"),
          pins: (pinnedPrompt ? [promptInstruction("dream-with-pinned-cards")] : []).join("\n"),
          optionalCards: (openCards.length
            ? [promptInstruction("dream-with-optional-cards")]
            : []
          ).join("\n"),
          sourceDirection: like
            ? promptInstruction("follow-source-identity")
            : promptInstruction("avoid-repeating-past-ideas"),
          inspiration: (like
            ? [promptInstruction("dream-more-like-this")]
            : inspiration
              ? [promptInstruction("dream-from-inspiration"), variedConcept!]
              : [variedConcept!]
          ).join("\n"),
          novelty: (newConcept
            ? [
                promptInstruction("use-taste-for-novelty"),
                `For one open visual choice: ${visualDirections[visualDraw % visualDirections.length]}`,
                promptInstruction("name-optional-motifs"),
              ]
            : []
          ).join("\n"),
          expressions: naturalFaces(),
          extendedThemes: uncensored ? `Theme: ${uncensoredTheme()}` : "Keep it safe for work.",
          contentRule: contentRule(Boolean(uncensored)),
          americanEnglish,
          replyFormat: newConcept ? conceptReply : reply,
          guide,
        }),
      },
      {
        role: "user",
        content: [
          ...(like && taste.learnt ? [`Taste profile: ${taste.learnt}`] : []),
          ...(newConcept && contentTaste.length ? ["Taste profile:", ...contentTaste] : []),
          ...ruleLines,
          ...briefLines,
          ...noteLines,
          ...(openCards.length
            ? [
                "Optional Library cards:",
                ...openCards.map(
                  ({ label, name, description }) => `- ${label}: ${name} · ${description}`,
                ),
              ]
            : []),
          "Liked prompts:",
          ...(examples.length ? examples.map((example) => `- ${example}`) : ["(none yet)"]),
          ...history,
          ...(cooling.length
            ? [`Recently repeated optional motifs to leave out this time: ${cooling.join(", ")}.`]
            : []),
          ...(disliked.length ? [`Disliked subjects to avoid: ${disliked.join(" | ")}`] : []),
          ...(tooSimilar.length ? [`Passed as too similar: ${tooSimilar.join(" | ")}`] : []),
          ...(repeats.length
            ? [
                "Recent images that came out alike; vary subject or role, framing, action and setting where open:",
                ...new Set(repeats.map((subject) => `- ${subject}`)),
              ]
            : []),
          ...(observations.length
            ? [
                "Other recent rendered shots; vary the viewpoint, camera distance, action or expression where open:",
                ...new Set(observations.map((caption) => `- ${caption}`)),
              ]
            : []),
          ...(like ? [`More like this one: ${clean(like, 1000)}`] : []),
          ...(inspiration ? [`Inspiration prompt: ${inspiration}`] : []),
          ...(loras.length ? [loraLine(loras)] : []),
        ].join("\n"),
      },
    ];
  }
  const freshProblem = freshConceptProblem(recent, noveltyPrompts, subjects, fixed);
  if (collectCards)
    messages[0].content +=
      '\nAfter writing the prompt, you may add a "cardContext" object to the JSON with "character", "outfit" and "scene" entries only for named subjects. Each entry has "name" and "description", both exact phrases from the prompt. Use a person\'s proper name and lasting looks, a named outfit and its garments, or a named place and its surroundings. Leave out any entry without both phrases. Keep the prompt as written.';
  /** Why a reply can't be used, or "" when it can. */
  const problem = (prompt: string, title: string, motifs: string[], cooling: string[]) => {
    if (!prompt) return "Your reply had no usable prompt.";
    const excluded = namedMotif(prompt, forbidden);
    if (excluded)
      return `Your prompt includes "${excluded}", which their exclusions or brief say to avoid.`;
    if (series || shots.length)
      return shots.some((shot) => normalised(shot) === normalised(prompt))
        ? "You repeated an earlier result of the series."
        : "";
    if (reword || seed || like)
      return normalised(prompt) === normalised(reword || seed || like!)
        ? "You repeated the prompt."
        : "";
    return freshProblem(prompt, title, motifs, cooling);
  };
  for (let attempt = 0; ; attempt++) {
    const { text, thinking = "" } = await writer.chat({
      call: "dream",
      model,
      messages,
      temperature: 1,
      // Reasoning models spend part of this on thinking before the idea.
      maxTokens: 1500,
      signal,
      onThinking,
      onDelta,
    });
    let reply: {
      prompt?: unknown;
      why?: unknown;
      title?: unknown;
      brief?: unknown;
      motifs?: unknown;
      cardContext?: unknown;
    } = {};
    try {
      reply = JSON.parse(/\{[\s\S]*\}/.exec(text)?.[0] || "");
    } catch {
      /* An unusable reply is retried or fails below. */
    }
    const idea = clean(reply.prompt, maxPromptCharacters);
    const prompt = idea && [pinnedPrompt, idea].filter(Boolean).join(" ");
    const title = replyTitle(reply.title);
    const chosenMotifs = newConcept ? ideaMotifs(reply.motifs, idea) : [];
    const wrong =
      prompt.length > maxPromptCharacters
        ? "Leave more room for the pinned cards by making your reply shorter."
        : problem(
            idea,
            title,
            chosenMotifs,
            newConcept ? cooledMotifs({ motifs: currentMotifs() }, fixed, forbidden, paused) : [],
          );
    if (!wrong) {
      // What the idea explores leads its why line, ahead of the writer's note.
      const why = [note, clean(reply.why, 160)].filter(Boolean).join(" · ");
      const ideaBrief = menuBrief(clean(reply.brief, 1000));
      const cardContext = collectCards
        ? { ...quotedCards(reply.cardContext, prompt), ...pinnedContext }
        : undefined;
      const briefed = !reword && !series;
      const inputs: DreamInputs = {
        ...(newConcept && !taste.on ? { tasteOff: true } : {}),
        ...(newConcept && drawnLikes.length ? { likes: drawnLikes } : {}),
        ...(newConcept && drawnStyles.length ? { styles: drawnStyles } : {}),
        ...(likedUsed.length ? { prompts: likedUsed } : {}),
        ...(briefed && projectName !== undefined ? { project: projectName } : {}),
        ...(briefed && notes.length ? { notes } : {}),
        ...(!reword && taste.guidance ? { guidance: taste.guidance } : {}),
        ...(!reword && taste.prefer ? { preferences: clean(taste.prefer, 400) } : {}),
      };
      return {
        idea,
        ...(newConcept ? { conceptMotifs: chosenMotifs } : {}),
        written: {
          prompt,
          why,
          thinking,
          model,
          ...(title ? { title } : {}),
          ...(ideaBrief && !namedMotif(ideaBrief, forbidden) ? { brief: ideaBrief } : {}),
          ...(chosenMotifs.length ? { motifs: chosenMotifs } : {}),
          ...(cardContext && Object.keys(cardContext).length ? { cardContext } : {}),
          ...(Object.keys(inputs).length ? { inputs } : {}),
        },
      };
    }
    if (attempt)
      throw Object.assign(new Error(`The text model's idea was unusable: ${wrong}`), {
        unusable: true,
      });
    onThinking("\n");
    onDelta("\n");
    messages = [
      messages[0],
      {
        role: "user",
        content: `${messages[1].content}\nRejected prompt: ${idea}\n${wrong} ${like || seed || series || reword ? "Keep the required source identity and iteration constraints." : pinnedPrompt ? "Keep the pinned details and find a substantially different action or composition." : brief.length ? "Keep what the brief describes and its styles and choose a different scene, action and composition; do not paraphrase the rejected idea." : "Choose a different concept, changing subject or subject role, scene, action and composition; do not paraphrase the rejected idea."}`,
      },
    ];
  }
}
