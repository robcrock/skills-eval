import { defineConfig } from "vite-plus";

export default defineConfig({
  lint: {
    options: {
      typeAware: true,
      typeCheck: true,
    },
  },
  fmt: {
    // Vendored byte-for-byte from emilkowalski/skills. Do not reformat.
    ignorePatterns: ["skills/**/SKILL.md", "skills/**/RECIPES.md"],
  },
});
