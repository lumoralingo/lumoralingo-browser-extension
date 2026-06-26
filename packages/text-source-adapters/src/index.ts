export interface TextSegment {
  id: string;
  text: string;
  source: string;
}

export interface MatchRange {
  start: number;
  end: number;
}

export type Unsubscribe = () => void;

export interface TextSourceAdapter {
  id: string;
  canHandle(location: Pick<Location, "hostname" | "pathname">): boolean;
  observe(callback: (segments: TextSegment[]) => void): Unsubscribe;
  highlight(segmentId: string, ranges: MatchRange[]): void;
}

export interface CaptionElement {
  textContent: string | null;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
}

export interface CaptionRoot {
  querySelectorAll(selector: string): ArrayLike<CaptionElement>;
}

export interface YouTubeCaptionAdapterOptions {
  root: CaptionRoot;
  mutationObserverFactory?: (callback: () => void) => {
    observe(target: CaptionRoot, options: { childList: boolean; characterData: boolean; subtree: boolean }): void;
    disconnect(): void;
  };
}

export class YouTubeCaptionAdapter implements TextSourceAdapter {
  readonly id = "youtube-captions";

  constructor(private readonly options: YouTubeCaptionAdapterOptions) {}

  canHandle(location: Pick<Location, "hostname" | "pathname">): boolean {
    return /(^|\.)youtube\.com$/i.test(location.hostname) && location.pathname.startsWith("/watch");
  }

  observe(callback: (segments: TextSegment[]) => void): Unsubscribe {
    const emit = () => callback(this.readSegments());
    emit();

    const observer = this.options.mutationObserverFactory?.(emit);
    observer?.observe(this.options.root, {
      childList: true,
      characterData: true,
      subtree: true
    });

    return () => observer?.disconnect();
  }

  highlight(segmentId: string, ranges: MatchRange[]): void {
    for (const element of Array.from(this.options.root.querySelectorAll("[data-caption-segment-id]"))) {
      if (element.getAttribute("data-caption-segment-id") !== segmentId) {
        continue;
      }
      element.setAttribute("data-owh-highlight-ranges", JSON.stringify(ranges));
    }
  }

  private readSegments(): TextSegment[] {
    return Array.from(this.options.root.querySelectorAll("[data-caption-segment-id]"))
      .map((element) => ({
        id: element.getAttribute("data-caption-segment-id") ?? "",
        text: element.textContent?.replace(/\s+/g, " ").trim() ?? "",
        source: this.id
      }))
      .filter((segment) => segment.id && segment.text);
  }
}
