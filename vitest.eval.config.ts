import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["eval/**/*.test.ts"],
    exclude: ["node_modules/**", "eval/holdout2.test.ts"],
  },
});
