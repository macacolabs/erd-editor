import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Local database files
    "data/**",
  ]),
  // Test scripts poke at untyped JSON frames and documents.
  { files: ["tests/**"], rules: { "@typescript-eslint/no-explicit-any": "off" } },
]);

export default eslintConfig;
