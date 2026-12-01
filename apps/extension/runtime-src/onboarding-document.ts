type ExtensionRuntime = { getURL(path: string): string };

export function onboardingPracticeScenario(
  location: Pick<Location, "protocol" | "href" | "hash">,
  runtime = (globalThis as typeof globalThis & { chrome?: { runtime?: ExtensionRuntime } }).chrome?.runtime
) {
  const documentUrl = "onboarding-practice.html";
  if (location?.protocol !== "chrome-extension:" ||
      !runtime?.getURL || location.href !== runtime.getURL(documentUrl) + location.hash) {
    return null;
  }
  switch (location.hash) {
    case "#welcome": return "welcome";
    case "#lookup": return "lookup";
    case "#wordbook": return "wordbook";
    case "#wordwise": return "wordwise";
    case "#captions": return "captions";
    default: return null;
  }
}
