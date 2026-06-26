import { describe, expect, test } from "vitest";
import { YouTubeCaptionAdapter, type CaptionElement, type CaptionRoot } from "../../packages/text-source-adapters/src/index.js";

class FakeCaptionElement implements CaptionElement {
  private readonly attributes = new Map<string, string>();

  constructor(
    readonly id: string,
    readonly textContent: string
  ) {
    this.attributes.set("data-caption-segment-id", id);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }
}

function fakeRoot(elements: FakeCaptionElement[]): CaptionRoot {
  return {
    querySelectorAll() {
      return elements;
    }
  };
}

describe("YouTubeCaptionAdapter", () => {
  test("detects YouTube watch pages only", () => {
    const adapter = new YouTubeCaptionAdapter({ root: fakeRoot([]) });

    expect(adapter.canHandle({ hostname: "www.youtube.com", pathname: "/watch" })).toBe(true);
    expect(adapter.canHandle({ hostname: "music.youtube.com", pathname: "/watch" })).toBe(true);
    expect(adapter.canHandle({ hostname: "www.youtube.com", pathname: "/shorts/abc" })).toBe(false);
    expect(adapter.canHandle({ hostname: "example.com", pathname: "/watch" })).toBe(false);
  });

  test("observes caption segments and marks highlight ranges", () => {
    const first = new FakeCaptionElement("seg-1", "The resilient context starts.");
    const adapter = new YouTubeCaptionAdapter({ root: fakeRoot([first]) });
    const snapshots: unknown[] = [];

    const unsubscribe = adapter.observe((segments) => snapshots.push(segments));
    adapter.highlight("seg-1", [{ start: 4, end: 13 }]);
    unsubscribe();

    expect(snapshots).toEqual([
      [
        {
          id: "seg-1",
          text: "The resilient context starts.",
          source: "youtube-captions"
        }
      ]
    ]);
    expect(first.getAttribute("data-owh-highlight-ranges")).toBe('[{"start":4,"end":13}]');
  });
});
