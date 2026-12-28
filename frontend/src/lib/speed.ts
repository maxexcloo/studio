/** A run's Speed: how it shares Radiance's cards, where its model runs both ways. "" is Automatic, which follows GPU Use. */
export const SPEEDS = [
  { value: "", label: "Automatic", description: "Full Speed, except background work." },
  { value: "full-speed", label: "Full Speed", description: "This work first, alone." },
  { value: "side-by-side", label: "Side by Side", description: "Slower, and text stays local." },
];
/** GPU Use, everyone's default for Speed (`radiance.gpu-use`). */
export const GPU_USES = SPEEDS.map((s) => ({ ...s, value: s.value || "automatic" }));
