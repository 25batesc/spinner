// Generates the JSON schema of each block the plugin owns, from the types in
// `protocol/linear.ts`: `schema/session.json` (the `linear` key of `session.yaml`),
// `schema/project.json` (`pipeline.linear` of a project's `spinner.yaml`) and
// `schema/settings.json` (`integrations.linear` of `settings.yaml`). The base's schemas do
// not describe these blocks: the base carries them and reads nothing inside. A development
// step, as `packages/protocol/scripts/generate-schema.ts` is. Run with `pnpm schema`.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createGenerator } from "ts-json-schema-generator";

const package_root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const SCHEMAS = [
    { type: "SessionLinear", output: "session.json", title: "session.yaml `linear`" },
    { type: "LinearConfig", output: "project.json", title: "spinner.yaml `pipeline.linear`" },
    {
        type: "LinearSettings",
        output: "settings.json",
        title: "settings.yaml `integrations.linear`",
    },
] as const;

for (const entry of SCHEMAS) {
    const output_path = resolve(package_root, "schema", entry.output);
    const generator = createGenerator({
        path: resolve(package_root, "protocol", "linear.ts"),
        tsconfig: resolve(package_root, "tsconfig.json"),
        type: entry.type,
        additionalProperties: false,
        // `tsc` checks the sources; the generator's own program lists the one file.
        skipTypeCheck: true,
    });
    const schema = generator.createSchema(entry.type);
    schema.$id = `https://spinner.dev/schema/plugins/linear/${entry.output}`;
    schema.title = `Spinner Linear plugin: ${entry.title}`;
    mkdirSync(dirname(output_path), { recursive: true });
    writeFileSync(output_path, `${JSON.stringify(schema, null, 4)}\n`);
    console.log(`wrote ${output_path}`);
}
