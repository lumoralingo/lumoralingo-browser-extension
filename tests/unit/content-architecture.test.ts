import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { extensionSourceDir } from "../../packages/test-harness/src/paths.js";

async function source(relativePath: string): Promise<string> {
  return readFile(resolve(extensionSourceDir, relativePath), "utf8");
}

describe("content-script architecture", () => {
  test("keeps the manifest entry as a minimal application bootstrap", async () => {
    const entry = await source("entries/content-script.js");
    expect(entry.trim().split(/\r?\n/)).toEqual([
      'import { startContentApplication } from "../content/application.js";',
      "",
      "startContentApplication();"
    ]);
  });

  test("keeps view composition separate from markdown, results, and styles", async () => {
    const view = await source("content/lookup/lookup-view.js");
    expect(view.split(/\r?\n/).length).toBeLessThan(50);
    expect(view).toContain('from "./lookup-markdown.js"');
    expect(view).toContain('from "./lookup-result-view.js"');
    expect(view).toContain('from "./lookup-view-styles.js"');
  });

  test("composes controllers from feature directories", async () => {
    const application = await source("content/application.js");
    for (const modulePath of [
      "captions/caption-interaction-controller",
      "captions/caption-lookup-controller",
      "state/configuration-controller",
      "highlighting/highlight-state-controller",
      "gloss/inline-gloss-controller",
      "interaction/interaction-target-controller",
      "wordbook/learning-controller",
      "lookup/lookup-popup-controller",
      "lookup/lookup-toolbar-controller",
      "wordbook/wordbook-controller"
    ]) {
      expect(application).toContain(`./${modulePath}.js`);
    }
  });
});
