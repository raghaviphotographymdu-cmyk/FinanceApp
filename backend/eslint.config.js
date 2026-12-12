import js from "@eslint/js";

export default [
  js.configs.recommended,
  { ignores: ["dist/**", "node_modules/**"] },
  {
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      globals: {
        Buffer: "readonly",
        console: "readonly",
        process: "readonly",
        setInterval: "readonly",
        setTimeout: "readonly"
      }
    },
    rules: {
      "no-console": "off"
    }
  }
];

