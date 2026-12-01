export const PRACTICE_CAPTION_CUES = [
  {
    lines: ["Stay curious.", "Look out the window."],
    word: "curious",
    definition: ["adjective", "Eager to learn or know more about something."]
  },
  {
    lines: ["The river winds", "through the valley."],
    word: "valley",
    definition: ["noun", "Low land between hills or mountains, often with a river running through it."]
  },
  {
    lines: ["Everything slows down at dusk."],
    word: "dusk",
    definition: ["noun", "The time in the evening when daylight fades."]
  }
] as const;

type PracticeCaptionCue = (typeof PRACTICE_CAPTION_CUES)[number];

function practiceCaptionCueAt(progress: number | null): PracticeCaptionCue {
  const index = Math.floor((progress ?? 0) * PRACTICE_CAPTION_CUES.length);
  return PRACTICE_CAPTION_CUES[Math.min(index, PRACTICE_CAPTION_CUES.length - 1)];
}

export function installPracticeCaptions(surface: HTMLElement): void {
  const caption = surface.querySelector(".caption-window");
  const train = surface.querySelector(".practice-scene-train");
  const document = surface.ownerDocument;
  const view = document.defaultView;
  if (!caption || !train || !view) return;

  let currentCue: PracticeCaptionCue;
  const showCue = (cue: PracticeCaptionCue) => {
    caption.replaceChildren(...cue.lines.map((text) => {
      const line = document.createElement("div");
      line.className = "caption-visual-line";
      const segment = document.createElement("span");
      segment.className = "ytp-caption-segment";
      segment.textContent = text;
      line.append(segment);
      return line;
    }));
    currentCue = cue;
  };

  const motion = view.matchMedia("(prefers-reduced-motion: no-preference)");
  let frame: number | null = null;
  const followScene = () => {
    if (frame !== null) view.cancelAnimationFrame(frame);
    frame = null;
    if (!motion.matches) return;
    const clock = train.getAnimations().find((animation) =>
      "animationName" in animation && animation.animationName === "practice-train-pass"
    );
    if (!clock) return;

    const tick = () => {
      // Use the scene's clock so hover pauses the captions at the same cue.
      if (clock.playState === "running") {
        const cue = practiceCaptionCueAt(clock.effect?.getComputedTiming().progress ?? null);
        // A hover style can land on the same frame as a cue boundary.
        if (cue !== currentCue && view.getComputedStyle(train).animationPlayState === "running") {
          showCue(cue);
        }
      }
      frame = view.requestAnimationFrame(tick);
    };
    frame = view.requestAnimationFrame(tick);
  };

  showCue(PRACTICE_CAPTION_CUES[0]);
  motion.addEventListener("change", followScene);
  followScene();
}
