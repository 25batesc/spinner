// Entry point of @spinner/protocol. This package holds types, constants, the JSON schema for
// `session.yaml`, and the pure runtime helpers that the daemon and the UI must agree on
// (for example `plan-entries.ts`: the entry token of a Plan line). It
// has no runtime dependencies so that every other package, including the browser UI, can
// import it.
export const PROTOCOL_VERSION = 1 as const;

export * from "./session.js";
export * from "./setup.js";
export * from "./stack-spec.js";
export * from "./address.js";
export * from "./stack-share.js";
export * from "./stack-login.js";
export * from "./session-stack-spec.js";
export * from "./events.js";
export * from "./api.js";
export * from "./pipeline.js";
export * from "./agent-event.js";
export * from "./threads.js";
export * from "./extension.js";
export * from "./desktop-bridge.js";
export * from "./theme.js";
export * from "./costs.js";
export * from "./subagents.js";
export * from "./plan-entries.js";
export * from "./redact.js";
export * from "./code.js";
export * from "./comments.js";
export * from "./files.js";
export * from "./library.js";
export * from "./shots.js";
export * from "./database.js";
export * from "./plugin.js";
export * from "./skills.js";
