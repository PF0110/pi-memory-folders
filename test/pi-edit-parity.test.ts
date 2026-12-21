import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { getPackageDir } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";

import { applyMemoryEdits } from "../extensions/memory.js";

type Edit = { oldText: string; newText: string };

interface PiEditDiff {
  normalizeToLF(text: string): string;
  applyEditsToNormalizedContent(
    normalizedContent: string,
    edits: Edit[],
    path: string,
  ): { newContent: string };
}

// Load Pi's own edit implementation from the installed devDependency. This is
// a dev-only parity check: if a Pi upgrade changes edit matching, these tests
// fail so the mirror in extensions/memory.ts can be updated.
const editDiffPath = join(getPackageDir(), "dist", "core", "tools", "edit-diff.js");
if (!existsSync(editDiffPath)) {
  throw new Error(`Pi edit-diff implementation not found at ${editDiffPath}`);
}
const piEditDiff = (await import(pathToFileURL(editDiffPath).href)) as PiEditDiff;

function piApply(content: string, edits: Edit[]): string | null {
  try {
    const withoutBom = content.startsWith("\uFEFF") ? content.slice(1) : content;
    const normalized = piEditDiff.normalizeToLF(withoutBom);
    return piEditDiff.applyEditsToNormalizedContent(normalized, edits, "memory.md").newContent;
  } catch {
    return null;
  }
}

const cases: Array<{ name: string; content: string; edits: Edit[] }> = [
  {
    name: "exact single edit",
    content: "---\nname: valid\ndescription: keep me\n---\nbody\n",
    edits: [{ oldText: "body", newText: "new body" }],
  },
  {
    name: "multiple disjoint edits",
    content: "---\nname: valid\ndescription: keep me\n---\nbody\n",
    edits: [
      { oldText: "name: valid", newText: "name: renamed" },
      { oldText: "body", newText: "new body" },
    ],
  },
  {
    name: "CRLF content with LF oldText",
    content: "---\r\nname: crlf\r\ndescription: keep\r\n---\r\nbody\r\n",
    edits: [{ oldText: "description: keep\n", newText: "" }],
  },
  {
    name: "BOM content",
    content: "\uFEFF---\nname: bom\ndescription: keep me\n---\nbody\n",
    edits: [{ oldText: "body", newText: "changed" }],
  },
  {
    name: "smart apostrophe fuzzy match",
    content: "---\nname: curly\ndescription: don\u2019t use pnpm\n---\nbody\n",
    edits: [{ oldText: "description: don't use pnpm", newText: "description: " }],
  },
  {
    name: "smart double quotes and dashes fuzzy match",
    content: "---\nname: curly-body\ndescription: keep me\n---\nrun \u201cpnpm\u201d \u2014 now\n",
    edits: [{ oldText: 'run "pnpm" - now', newText: 'run "pnpm" - fixed' }],
  },
  {
    name: "trailing whitespace fuzzy match",
    content: "---\nname: trailing\ndescription: keep me\n---\nline one   \nline two\n",
    edits: [{ oldText: "line one\nline two", newText: "line one\nline changed" }],
  },
  {
    name: "NFKC fullwidth fuzzy match",
    content: "---\nname: full\ndescription: use \uFF50\uFF4E\uFF50\uFF4D now\n---\nbody\n",
    edits: [{ oldText: "description: use pnpm now", newText: "description: use npm now" }],
  },
  {
    name: "special unicode spaces fuzzy match",
    content: "---\nname: space\ndescription: a\u00A0b\u3000c\n---\nbody\n",
    edits: [{ oldText: "description: a b c", newText: "description: abc" }],
  },
  {
    name: "exact and fuzzy edits share fuzzy space",
    content: "---\nname: mixed\ndescription: keep me\n---\nfirst   \nsecond \u2014 line\n",
    edits: [
      { oldText: "name: mixed", newText: "name: mixed2" },
      { oldText: "first\nsecond - line", newText: "first\nsecond - changed" },
    ],
  },
  {
    name: "$ replacement pattern stays literal",
    content: "---\nname: dollar\ndescription: keep me\n---\nbody\n",
    edits: [{ oldText: "description: keep me", newText: "description: $'" }],
  },
  {
    name: "not found",
    content: "---\nname: valid\ndescription: keep me\n---\nbody\n",
    edits: [{ oldText: "missing", newText: "x" }],
  },
  {
    name: "duplicate exact",
    content: "---\nname: valid\ndescription: keep me\n---\nbody body\n",
    edits: [{ oldText: "body", newText: "x" }],
  },
  {
    name: "duplicate only after fuzzy normalization",
    content: "---\nname: valid\ndescription: keep me\n---\nfoo\n\uFF46\uFF4F\uFF4F\n",
    edits: [{ oldText: "foo", newText: "bar" }],
  },
  {
    name: "overlapping edits",
    content: "---\nname: valid\ndescription: keep me\n---\nbody\n",
    edits: [
      { oldText: "body", newText: "one" },
      { oldText: "od", newText: "two" },
    ],
  },
  {
    name: "empty oldText",
    content: "---\nname: valid\ndescription: keep me\n---\nbody\n",
    edits: [{ oldText: "", newText: "x" }],
  },
  {
    name: "no change",
    content: "---\nname: valid\ndescription: keep me\n---\nbody\n",
    edits: [{ oldText: "body", newText: "body" }],
  },
];

describe("edit simulation parity with installed Pi", () => {
  for (const testCase of cases) {
    it(testCase.name, () => {
      expect(applyMemoryEdits(testCase.content, testCase.edits)).toBe(
        piApply(testCase.content, testCase.edits),
      );
    });
  }
});
