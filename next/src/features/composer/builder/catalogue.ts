// Prototype phrase catalogue for the prompt builders (?composer=a|b|c). Phrases are prompt text,
// so they use American English. Section order is the order phrases take in the prompt.
export type Section = { id: string; name: string; phrases: string[] };

export const SECTIONS: Section[] = [
  {
    id: "subject",
    name: "Subject",
    phrases: [
      "an elderly fisherman",
      "a young dancer",
      "a red fox",
      "a glass perfume bottle",
      "a lone lighthouse",
      "a street food vendor",
      "a vintage motorcycle",
      "a cozy mountain cabin",
    ],
  },
  {
    id: "action",
    name: "Action",
    phrases: [
      "looking over the shoulder",
      "walking toward the camera",
      "mid-laugh",
      "sitting cross-legged",
      "reaching out",
      "lost in thought",
      "caught mid-jump",
      "resting in stillness",
    ],
  },
  {
    id: "setting",
    name: "Setting",
    phrases: [
      "on a rain-soaked city street",
      "in a sunlit meadow",
      "inside a cluttered workshop",
      "on a foggy harbor",
      "in a neon-lit alley",
      "on a minimalist studio set",
      "in a desert at dusk",
      "in a quiet library",
    ],
  },
  {
    id: "style",
    name: "Style",
    phrases: [
      "editorial photography",
      "35mm film photograph",
      "watercolor illustration",
      "cinematic still",
      "studio product shot",
      "anime key visual",
      "oil painting",
      "documentary photography",
    ],
  },
  {
    id: "light",
    name: "Light",
    phrases: [
      "golden hour light",
      "soft window light",
      "hard noon sun",
      "neon glow",
      "overcast diffused light",
      "rim light",
      "candlelight",
      "high-contrast chiaroscuro",
    ],
  },
  {
    id: "camera",
    name: "Camera",
    phrases: [
      "close-up",
      "wide establishing shot",
      "low angle",
      "overhead flat lay",
      "85mm lens, shallow depth of field",
      "35mm lens",
      "macro detail",
      "dutch angle",
    ],
  },
];

/** Packs: named sets of parts that apply together, replacing those sections' phrases. */
export const PACKS: { name: string; phrases: string[] }[] = [
  {
    name: "Film Noir",
    phrases: ["in a neon-lit alley", "cinematic still", "high-contrast chiaroscuro", "low angle"],
  },
  {
    name: "Golden Portrait",
    phrases: ["editorial photography", "golden hour light", "85mm lens, shallow depth of field"],
  },
  {
    name: "Product Studio",
    phrases: ["on a minimalist studio set", "studio product shot", "rim light", "macro detail"],
  },
  {
    name: "Street Story",
    phrases: [
      "on a rain-soaked city street",
      "documentary photography",
      "overcast diffused light",
      "35mm lens",
    ],
  },
  {
    name: "Storybook",
    phrases: ["in a sunlit meadow", "watercolor illustration", "soft window light", "close-up"],
  },
];
