// Replaced with package.json's version by scripts/build-chat.mjs; undefined when run from source.
declare const __ARGUS_VERSION__: string | undefined;

export const BUILD_VERSION: string | undefined = typeof __ARGUS_VERSION__ === "string" ? __ARGUS_VERSION__ : undefined;
