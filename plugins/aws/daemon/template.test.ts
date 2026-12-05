// Goal: the example the README walks through is what the README says it is: the `aws:`
// block of its project file is within the block's bounds, and the example template passes
// every rule a plan checks before AWS is asked. Method: the README's own YAML block and
// `examples/postgres.yaml`, read from the files and given to the plugin's pure rules.
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";
import type { PluginBlock } from "@spinner/protocol";
import { aws_block, block_problems } from "../protocol/aws.js";
import { TEMPLATE_BYTES_MAX, template_hash, template_problems } from "./template.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const template = readFileSync(join(root, "examples", "postgres.yaml"), "utf8");

/** The project file of the README: the first YAML block that has an `aws:` key. */
function readme_spec(): PluginBlock {
    const readme = readFileSync(join(root, "README.md"), "utf8");
    const blocks = [...readme.matchAll(/```yaml\n([\s\S]*?)```/g)].map((match) => match[1] ?? "");
    const found = blocks.find((block) => /^aws:/m.test(block) && /^name: arena$/m.test(block));
    if (found === undefined) {
        throw new Error("the README has no project file for arena");
    }
    // SAFETY: the README's example is a project file, and so a mapping.
    return parse(found) as PluginBlock;
}

describe("the example of the README", () => {
    it("has an `aws:` block within its bounds, with no account in it", () => {
        const spec = readme_spec();
        const repos = Object.keys(spec["repos"] ?? {});
        expect(block_problems(spec["aws"] ?? null, "arena", repos)).toEqual([]);
        const block = aws_block(spec["aws"], "arena");
        expect(block.environments).toEqual([
            { name: "staging", protected: false }, { name: "prod", protected: true },
        ]);
        expect(block.template).toEqual({ repo: "server", path: "infra/arena.yaml" });
    });

    it("has a template that passes every rule of a plan", () => {
        const block = aws_block(readme_spec()["aws"], "arena");
        expect(template_problems(template, block)).toEqual([]);
        expect(Buffer.byteLength(template)).toBeLessThan(TEMPLATE_BYTES_MAX);
        expect(template_hash(template)).toMatch(/^[0-9a-f]{64}$/);
    });

    it("says of itself that it was never run, and holds no secret", () => {
        expect(template.split("\n")[0]).toBe("# AN EXAMPLE. IT WAS NEVER RUN AGAINST AWS.");
        expect(template).not.toMatch(/^\s*MasterUserPassword:/m);
        expect(template).toContain("ManageMasterUserPassword: true");
        expect(template).not.toMatch(/\b\d{12}\b|arn:aws/);
    });
});
