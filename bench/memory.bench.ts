import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, bench, describe } from "vitest";

import { memorySection, resetMemoryScanCache } from "../extensions/memory.js";

const root = mkdtempSync(join(tmpdir(), "pi-memory-bench-"));
const agentDir = join(root, "agent");
const project = join(root, "project");
mkdirSync(join(project, "pi-memory"), { recursive: true });

for (let i = 0; i < 200; i += 1) {
  const file = `memory-${String(i).padStart(3, "0")}.md`;
  writeFileSync(
    join(project, "pi-memory", file),
    `---\nname: memory ${i}\ndescription: benchmark memory number ${i} for the scan cache path\n---\nbody\n`,
    "utf-8",
  );
}

describe("memory scan (200 files)", () => {
  bench("cold scan (cache reset)", () => {
    resetMemoryScanCache();
    memorySection(project, { agentDir, stopAt: root });
  });

  bench("warm scan (cache hit)", () => {
    memorySection(project, { agentDir, stopAt: root });
  });
});

afterAll(() => {
  resetMemoryScanCache();
  rmSync(root, { recursive: true, force: true });
});
