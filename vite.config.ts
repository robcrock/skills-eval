import { defineConfig } from "vite-plus";

export default defineConfig({
  lint: {
    options: {
      typeAware: true,
      typeCheck: true,
    },
  },
  fmt: {
    ignorePatterns: [
      // Vendored byte-for-byte from emilkowalski/skills. Do not reformat.
      "skills/**/SKILL.md",
      "skills/**/RECIPES.md",
      // Generated reports. Column width follows the run, so oxfmt would rewrite the tables.
      "results/**",
      "reports/**",
    ],
  },
});
