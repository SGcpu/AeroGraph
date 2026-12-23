import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    ignores: ["**/dist/**", "**/node_modules/**", "**/.venv/**", "**/coverage/**", "**/*.config.*", "packages/studio/collector/**", "packages/studio/web-dist/**"]
  },
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-unused-vars": ["warn", { "argsIgnorePattern": "^_", "varsIgnorePattern": "^_" }],
      "no-undef": "off",
      "no-empty": ["error", { "allowEmptyCatch": true }],
      "no-case-declarations": "off"
    }
  }
);
