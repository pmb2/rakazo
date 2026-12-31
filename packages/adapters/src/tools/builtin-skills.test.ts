import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BUILTIN_AGENT_SKILLS, GBOT_DOCS_URLS } from "./builtin-skills.prompt.js";

const repoFile = (path: string) => new URL(`../../../../${path}`, import.meta.url);
const publishedSlugs = [
  ...readFileSync(repoFile("apps/www/src/docs.ts"), "utf8").matchAll(/slug: "([\w-]+)"/g),
].map((match) => match[1]);
const CHANGELOG_URL = "https://gbot.backus.agency/changelog.md";

describe("GBot skill", () => {
  it("links only to published docs pages", () => {
    const skill = BUILTIN_AGENT_SKILLS.find((s) => s.name === "GBot")!;
    const urls = [...skill.content.matchAll(/https?:\/\/\S+/g)].map((match) => match[0]);
    expect(urls).toEqual(GBOT_DOCS_URLS);
    for (const url of urls.filter((url) => url !== CHANGELOG_URL)) {
      const slug =
        url === "https://gbot.backus.agency/docs.md"
          ? publishedSlugs[0]
          : /^https:\/\/(?:gbot\.com|gbot\.backus\.agency)\/docs\/([\w-]+)\.md$/.exec(url)?.[1];
      expect(publishedSlugs, url).toContain(slug);
      expect(existsSync(repoFile(`docs/${slug}.md`)), url).toBe(true);
    }
  });

  it("ships the Google Sign-In skill", () => {
    const skill = BUILTIN_AGENT_SKILLS.find((s) => s.name === "Google Sign-In")!;
    expect(skill.description).toContain("Google");
    expect(skill.content).toContain("https://accounts.google.com");
    expect(skill.content).toContain("Continue with Google");
  });

  it("links the release notes the site serves from the repository's changelog", () => {
    expect(GBOT_DOCS_URLS).toContain(CHANGELOG_URL);
    // The route must serve the repository's own changelog, not a copy of it.
    expect(readFileSync(repoFile("apps/www/src/pages/changelog.md.ts"), "utf8")).toContain(
      'getCollection("changelog")',
    );
    // The collection reads the repository's own changelog, so there is no second copy.
    expect(readFileSync(repoFile("apps/www/src/content.config.ts"), "utf8")).toContain(
      'new URL("../../../CHANGELOG.md", import.meta.url)',
    );
  });
});
