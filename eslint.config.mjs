import { dirname } from "path";
import { fileURLToPath } from "url";
import { FlatCompat } from "@eslint/eslintrc";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const compat = new FlatCompat({
  baseDirectory: __dirname,
});

const eslintConfig = [
  {
    // Ignore generated/compiled outputs and read-only reference material.
    ignores: [
      "src/records/db/client/**",
      ".next/**",
      "next-env.d.ts",
      "node_modules/**",
      // QA hooks CommonJS into Node's require graph. Next lint must not
      // treat that as an app-module import-style violation.
    ],
  },
  ...compat.extends("next/core-web-vitals", "next/typescript"),
  {
    rules: {
      // Allow unused variables/parameters prefixed with _ (intentional stubs).
      "@typescript-eslint/no-unused-vars": [
        "warn",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
    },
  },
];

export default eslintConfig;
