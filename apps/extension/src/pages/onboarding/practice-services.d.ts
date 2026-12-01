import type { LookupPort } from "../../content/lookup/lookup-transport.js";

export function createPracticeServices(
  scenario: "welcome" | "lookup" | "wordbook" | "wordwise" | "captions",
  uiLocale: string,
  explanationLocale?: string
): {
  sendMessage(message: {
    type: string;
    canonical?: string;
    word?: string;
    items?: Array<{ id: string; term: string; context: string; lookupKind: "word" | "phrase" }>;
  }): Promise<unknown>;
  connectLookup(): LookupPort;
};
