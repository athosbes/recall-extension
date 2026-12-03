import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

export default tseslint.config(
  // `.claude/**` holds the worktrees Claude Code checks out for parallel
  // sessions. They are copies of this repository at another commit, so linting
  // them reports the same files twice — and reports them wrongly, because the
  // `files` patterns below are relative to the repository root and do not match
  // a path nested under a worktree.
  { ignores: ["dist/**", "node_modules/**", "coverage/**", ".claude/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["client/src/**/*.{ts,tsx}"],
    languageOptions: {
      ecmaVersion: 2022,
      globals: { ...globals.browser, chrome: "readonly" },
    },
    plugins: { "react-hooks": reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "@typescript-eslint/no-explicit-any": "warn",
      "no-console": ["warn", { allow: ["warn", "error"] }],
    },
  },
  {
    // Injected as a classic script, so it is plain browser JavaScript.
    files: ["client/public/*.js"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "script",
      globals: { ...globals.browser, chrome: "readonly" },
    },
  },
  {
    files: ["scripts/**/*.mjs", "e2e/**/*.mjs", "*.config.{js,ts}"],
    languageOptions: { ecmaVersion: 2022, globals: globals.node },
  },
  {
    // The end-to-end run drives a browser from Node, and the code it evaluates
    // inside the extension is browser code with `chrome` in scope.
    files: ["e2e/**/*.ts"],
    languageOptions: {
      ecmaVersion: 2022,
      globals: { ...globals.node, chrome: "readonly" },
    },
    rules: {
      "no-console": ["warn", { allow: ["warn", "error"] }],
    },
  },
);
