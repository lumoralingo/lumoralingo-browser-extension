import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { extensionSourceDir } from "../../packages/test-harness/src/paths.js";

async function source(relativePath: string): Promise<string> {
  return readFile(resolve(extensionSourceDir, relativePath), "utf8");
}

describe("content-script architecture", () => {
  test("keeps the manifest entry as a minimal application bootstrap", async () => {
    const entry = await source("content-script.js");
    expect(entry.trim().split(/\r?\n/)).toEqual([
      'import { startContentApplication } from "./content/application.js";',
      "",
      "startContentApplication();"
    ]);
  });

  test("keeps view composition separate from markdown, results, and styles", async () => {
    const view = await source("content/lookup-view.js");
    expect(view.split(/\r?\n/).length).toBeLessThan(50);
    expect(view).toContain('from "./lookup-markdown.js"');
    expect(view).toContain('from "./lookup-result-view.js"');
    expect(view).toContain('from "./lookup-view-styles.js"');
  });

  test("composes focused content controllers", async () => {
    const application = await source("content/application.js");
    for (const moduleName of [
      "caption-interaction-controller",
      "caption-lookup-controller",
      "configuration-controller",
      "highlight-state-controller",
      "interaction-target-controller",
      "learning-controller",
      "lookup-popup-controller",
      "lookup-toolbar-controller",
      "wordbook-controller"
    ]) {
      expect(application).toContain(`./${moduleName}.js`);
    }
  });
});
