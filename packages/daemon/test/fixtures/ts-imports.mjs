// The daemon's sources import each other as `./x.js`, which is what the build emits. The
// terminal tests run the terminal host from source, so this hook points such an import at
// the `.ts` file beside it. Use: `node --experimental-transform-types --import <this>`.
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath, URL } from "node:url";

registerHooks({
    resolve(specifier, context, next) {
        const relative = specifier.startsWith(".") && specifier.endsWith(".js");
        if (relative && context.parentURL !== undefined && context.parentURL.startsWith("file:")) {
            const source = new URL(`${specifier.slice(0, -3)}.ts`, context.parentURL);
            if (existsSync(fileURLToPath(source))) {
                return next(source.href, context);
            }
        }
        return next(specifier, context);
    },
});
