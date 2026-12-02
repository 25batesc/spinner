// Makes `node-pty` impossible to load in the terminal host a test starts, as on a
// machine where its binary is missing. Use: `node --import <this>`.
import { registerHooks } from "node:module";

registerHooks({
    resolve(specifier, context, next) {
        if (specifier === "node-pty") {
            throw new Error("missing binary");
        }
        return next(specifier, context);
    },
});
