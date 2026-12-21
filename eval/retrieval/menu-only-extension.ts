import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { buildMemorySection, getAgentDir, memoryGroupsAsync } from "../../extensions/memory.js";

// Eval-only variant: same menu/index as the product, without the Focus line,
// so pure-menu read-hit can be measured against the index text alone.
export default function menuOnlyMemory(pi: ExtensionAPI) {
  pi.on("before_agent_start", async (event, ctx) => {
    const options = event.systemPromptOptions;
    if (!options) return;
    const groups = await memoryGroupsAsync(ctx.cwd);
    options.sections.memory = buildMemorySection(ctx.cwd, groups, getAgentDir());
    delete options.sections.memory_focus;
  });
}
