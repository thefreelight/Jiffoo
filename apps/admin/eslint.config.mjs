import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTypeScript from "eslint-config-next/typescript";
import adminPresentation from "./tools/eslint-presentation.mjs";

// Expand this list as a surface adopts the Admin presentation conventions.
// For an intentional exception, use a rule-specific ESLint disable with its reason.
const auditedPages = "app/**/{products,customers,orders,audit-events,notifications,settings,storefront-code}/page.tsx";

export default defineConfig([
  ...nextVitals,
  ...nextTypeScript,
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-empty-object-type": "off",
      "@typescript-eslint/no-require-imports": "off",
      "react-hooks/set-state-in-effect": "off",
      "react-hooks/exhaustive-deps": "warn",
    },
  },
  {
    files: [
      auditedPages,
      "components/{layout,list,operations,ui}/**/*.{ts,tsx}",
    ],
    plugins: { "admin-ui": adminPresentation },
    rules: { "admin-ui/prefer-radius-token": "error" },
  },
  {
    files: [auditedPages],
    plugins: { "admin-ui": adminPresentation },
    rules: { "admin-ui/no-inline-page-title-typography": "error" },
  },
  globalIgnores([".next/**", ".next-*/**", "out/**", "build/**", "next-env.d.ts"]),
]);
