import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { LoginBody, CreateGroupBody, ListArticlesQueryParams } from "@workspace/api-zod";
import { sanitizeArticleHtml } from "../src/lib/sanitize";

test("the lockfile keeps every GitHub-reported dependency on a patched release", () => {
  const lock = readFileSync(new URL("../../../pnpm-lock.yaml", import.meta.url), "utf8");
  const minimums: Record<string, string> = {
    "node-forge": "1.6.0",
    "cross-spawn": "7.1.2",
    unzipper: "0.12.5",
    domutils: "4.1.2",
    "probe-image-size": "7.6.0",
    tar: "8.2.3",
    "@modelcontextprotocol/sdk": "1.32.0",
    zod: "4.6.6",
    vite: "7.3.7",
    dompurify: "3.5.2",
    "markdown-it": "14.3.3",
    multer: "2.5.0",
    "body-parser": "2.4.0",
    undici: "6.29.1",
    nodemailer: "10.6.1",
    "sanitize-html": "2.18.2",
    "decode-uri-component": "0.5.1",
    "ip-address": "10.7.6",
    qs: "6.17.1",
    "fast-uri": "3.1.9",
    hono: "4.13.28",
    "css-what": "8.1.0",
    "postcss-selector-parser": "7.1.8",
    terser: "5.51.4",
    "ua-parser-js": "1.0.42",
  };
  for (const [name, minimum] of Object.entries(minimums)) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const versions = [...lock.matchAll(new RegExp(`^  '?${escaped}@(\\d+\\.\\d+\\.\\d+)'?:$`, "gm"))];
    assert.ok(versions.length, `${name} must be present in the lockfile`);
    for (const [, version] of versions) {
      const actual = version.split(".").map(Number);
      const required = minimum.split(".").map(Number);
      const comparison = actual.reduce((result, part, index) => result || part - required[index], 0);
      assert.ok(comparison >= 0, `${name}@${version} must be at least ${minimum}`);
    }
  }
});

test("every ws release line in the lockfile is patched", () => {
  const lock = readFileSync(new URL("../../../pnpm-lock.yaml", import.meta.url), "utf8");
  const patched: Record<string, [number, number]> = { "6": [2, 9], "7": [5, 16], "8": [23, 4] };
  const versions = [...lock.matchAll(/^  ws@(\d+)\.(\d+)\.(\d+):$/gm)];
  assert.ok(versions.length, "ws must be present");
  for (const [, major, minor, patch] of versions) {
    const minimum = patched[major];
    if (!minimum) { assert.ok(Number(major) > 8, `ws ${major}.x has no patched release`); continue; }
    assert.ok(
      Number(minor) > minimum[0] || (Number(minor) === minimum[0] && Number(patch) >= minimum[1]),
      `ws@${major}.${minor}.${patch} must be patched`,
    );
  }
});

test("modern glob and minimatch are patched without replacing their legacy APIs", () => {
  const lock = readFileSync(new URL("../../../pnpm-lock.yaml", import.meta.url), "utf8");
  for (const [name, legacyMajor, patchedMajor, patchedMinor, patchedPatch] of [
    ["glob", 7, 15, 0, 14],
    ["minimatch", 3, 11, 0, 25],
  ] as const) {
    const versions = [...lock.matchAll(new RegExp(`^  ${name}@(\\d+)\\.(\\d+)\\.(\\d+):$`, "gm"))];
    assert.ok(versions.length, `${name} must be present`);
    for (const [, major, minor, patch] of versions) {
      const actual = [Number(major), Number(minor), Number(patch)];
      if (actual[0] === legacyMajor) continue;
      const minimum = [patchedMajor, patchedMinor, patchedPatch];
      const comparison = actual.reduce((result, part, index) => result || part - minimum[index], 0);
      assert.ok(comparison >= 0, `${name}@${actual.join(".")} must be patched`);
    }
  }
});

test("Docker installs the same patched SMTP dependency as the workspace", () => {
  const docker = readFileSync(new URL("../../../Dockerfile", import.meta.url), "utf8");
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const runtime = JSON.parse(readFileSync(new URL("../../../docker/runtime-package.json", import.meta.url), "utf8"));
  assert.ok(docker.includes("COPY docker/runtime-package.json ./package.json"));
  assert.ok(docker.includes("npm install --omit=dev --no-package-lock"));
  assert.equal(runtime.dependencies.nodemailer, manifest.dependencies.nodemailer.replace(/^\^/, ""));
  assert.equal(runtime.overrides.minimatch, "11.0.31");
  for (const specifier of Object.values(runtime.dependencies) as string[]) {
    assert.doesNotMatch(specifier, /^(?:catalog|workspace|link):/);
  }
});

test("the upgraded HTML sanitizer rejects active markup and preserves article metadata", () => {
  const cleaned = sanitizeArticleHtml(
    '<meta http-equiv="refresh" content="0;url=javascript:alert(1)">' +
    '<svg><animate attributeName="href" values="javascript:alert(1)"></animate></svg>' +
    '<a href="javascript:alert(1)" onclick="alert(1)">Link</a>' +
    '<div class="infobox" data-title="Summary" data-rows="[]"><p>Article text</p></div>' +
    '<img src="/api/uploads/diagram.png" data-diagram="drawio" alt="Diagram">' +
    '<sup data-citation-id="c-abc" data-citation-url="https://example.test/source">1</sup>',
  );
  assert.doesNotMatch(cleaned, /javascript:|onclick|<meta|<svg|<animate/i);
  assert.ok(cleaned.includes('data-title="Summary"'));
  assert.ok(cleaned.includes("<p>Article text</p>"));
  assert.ok(cleaned.includes('data-diagram="drawio"'));
  assert.ok(cleaned.includes('data-citation-url="https://example.test/source"'));
});

test("oversized constrained arrays are rejected before validating their elements", () => {
  let visited = 0;
  const schema = z.array(z.string().superRefine(() => { visited++; })).max(2);
  const result = schema.safeParse(Array(4096).fill("value"));
  assert.equal(result.success, false);
  assert.equal(visited, 0, "Reject oversized input without allocating per-element validation results");
  if (!result.success) assert.equal(result.error.issues[0].code, "too_big");
});

test("generated Zod 4 validators retain login, required-field and query coercion behavior", () => {
  assert.equal(LoginBody.safeParse({ email: "user@example.test", password: "test-password" }).success, true);
  assert.equal(LoginBody.safeParse({ email: "not-an-email", password: "test-password" }).success, false);
  assert.equal(CreateGroupBody.safeParse({ name: "" }).success, false);
  assert.equal(CreateGroupBody.safeParse({ name: "Team", description: "" }).success, true);
  const query = ListArticlesQueryParams.parse({ limit: "20", offset: "0" });
  assert.equal(query.limit, 20);
  assert.equal(query.offset, 0);
});
