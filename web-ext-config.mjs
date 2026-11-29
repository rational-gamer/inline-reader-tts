// web-ext configuration: the add-on is the repository root, so the development
// files are excluded here instead of being kept in a separate source directory.
export default {
  ignoreFiles: [
    ".git",
    ".git/**",
    ".firefox-debug",
    ".firefox-debug/**",
    ".amo-upload-uuid",
    ".gitignore",
    "node_modules",
    "node_modules/**",
    "test",
    "test/**",
    "scripts",
    "scripts/**",
    "docs",
    "docs/**",
    "web-ext-artifacts",
    "web-ext-artifacts/**",
    "*.md",
    "package.json",
    "package-lock.json",
    "amo-metadata.json",
    "web-ext-config.mjs",
  ],
};
