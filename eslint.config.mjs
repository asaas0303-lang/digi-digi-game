import globals from "globals";
import html from "eslint-plugin-html";

const realErrorRules = {
  "no-dupe-args": "error",
  "no-dupe-keys": "error",
  "no-duplicate-case": "error",
  "no-func-assign": "error",
  "no-const-assign": "error",
  "no-unreachable": "warn",
  "use-isnan": "error",
  "valid-typeof": "error",
  "no-unsafe-negation": "error",
  "no-irregular-whitespace": "error",
  "no-debugger": "error"
};

const browserAndGameGlobals = {
  ...globals.browser,
  THREE: "readonly",
  Telegram: "readonly",
  DIGI_MP: "writable",
  DIGI_TOUR: "writable",
  DIGI_SFX: "writable",
  DIGI_TG_PROFILE: "writable"
};

export default [
  {
    ignores: ["node_modules/**", "public/**", "data/**", "scratch/**", "docs/**", "scripts/_extract_*.js"]
  },
  {
    files: ["server.js", "mp_engine.js", "tournament_engine.js", "scripts/digi_guard.js"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "commonjs",
      globals: {
        ...globals.node
      }
    },
    rules: realErrorRules
  },
  {
    files: [
      "mp-client.js",
      "tournament-ui.js",
      "gifts-catalog.js",
      "gifts-ui.js",
      "weekly-champion.js",
      "telegram-bridge.js",
      "sfx-engine.js"
    ],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "script",
      globals: {
        ...browserAndGameGlobals,
        module: "readonly",
        exports: "readonly"
      }
    },
    rules: realErrorRules
  },
  {
    files: ["index.html"],
    plugins: {
      html
    },
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "script",
      globals: browserAndGameGlobals
    },
    rules: realErrorRules
  }
];
