import { classifyYouTubeRoute } from "../../../packages/text-source-adapters/src/index.js";
import { createTextSourceRuntime } from "./runtime.js";

export * from "../../../packages/text-source-adapters/src/index.js";
export * from "./activity.js";
export * from "./caption.js";
export * from "./interaction.js";
export * from "./playback.js";
export * from "./route.js";
export * from "./runtime.js";
export * from "./scheduling.js";

export const TEXT_SOURCE_RUNTIME_VERSION = "0.3.0";

export const textSourceRuntimeApi = Object.freeze({
  classifyYouTubeRoute,
  createTextSourceRuntime
});

declare global {
  // The IIFE build publishes only the bootstrap surface; testable internals remain module exports.
  var __OWH_TEXT_SOURCE_RUNTIME__: typeof textSourceRuntimeApi | undefined;
}

globalThis.__OWH_TEXT_SOURCE_RUNTIME__ = textSourceRuntimeApi;
