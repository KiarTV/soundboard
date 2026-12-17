import { defineConfig } from "eslint/config";
import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";

export default defineConfig(
  // scripts/vault.mjs is the brain's shared copy; keep it identical to the template.
  {
    ignores: [
      "dist",
      "target",
      "src-tauri",
      "docs",
      ".claude",
      "scripts/vault.mjs",
    ],
  },
  js.configs.recommended,
  tseslint.configs.strict,
  reactHooks.configs.flat.recommended,
  { languageOptions: { globals: globals.browser } },
  { files: ["scripts/**"], languageOptions: { globals: globals.node } },
);
