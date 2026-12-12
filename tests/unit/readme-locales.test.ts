import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { workspaceRoot } from "../../packages/test-harness/src/paths.js";
import { demoText, description, filename, languageLinks, readmeLanguages } from "../../tools/readme-locale.js";

const read = (path: string) => readFileSync(join(workspaceRoot, path), "utf8").replaceAll("\r\n", "\n");
const languages = readmeLanguages();
const english = read("README.md");
const codeBlocks = (text: string) => text.match(/```[^`]+```/g);

test.each(languages)("%s README links, packaged description and self-hosting examples stay in sync", tag => {
  const markdown = read(filename(tag));
  expect(markdown.split("\n")).toContain(languageLinks(tag, languages));
  expect(markdown.split("\n")).toContain(description(tag));
  expect(codeBlocks(markdown)).toEqual(codeBlocks(english));
  const headings = [...markdown.matchAll(/^## (.+)$/gm)].map(([, title]) => title.toLowerCase().replaceAll(" ", "-"));
  for (const [, anchor] of markdown.matchAll(/\]\(#([^)]+)\)/g)) expect(headings).toContain(anchor);
});

test.each(languages.filter(tag => filename(tag) !== "README.md"))("%s demos match the translated Markdown and English animations", tag => {
  for (const { name, path, stamp, title, alt } of demoText(read(filename(tag)), tag)) {
    const svg = read(path);
    const markers = [stamp, `xml:lang="${tag}"`, `<title id="title">${title}</title>`,
      `<desc id="description">${alt}</desc>`, "prefers-reduced-motion: no-preference"];
    expect(/<text\b/.test(svg), `Keep captions below ${path}, not inside the animation`).toBe(false);
    if (name === "lookup" || name === "captions") markers.push('id="quick-note"', 'href="data:image/png;base64,');
    for (const marker of markers) expect(svg.includes(marker), `Run pnpm readme:locale ${tag} to refresh ${path}`).toBe(true);
    expect(/<script|<foreignObject|\bhref="(?!#|data:image\/(?:png|webp);base64,)/i.test(svg)).toBe(false);
  }
});
