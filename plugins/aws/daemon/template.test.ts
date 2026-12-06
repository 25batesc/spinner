// Goal: the example the README walks through is what the README says it is: the `aws:`
// block of its project file is within the block's bounds, and the example template passes
// every rule a plan checks before AWS is asked; and the four rules of a database refuse
// what they say, by type, for a literal and for a function. Method: the README's own YAML
// block and `examples/postgres.yaml`, read from the files and given to the plugin's pure
// rules; then small templates written here.
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";
import type { PluginBlock } from "@spinner/protocol";
import { aws_block, block_problems, type AwsBlock } from "../protocol/aws.js";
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

describe("the four rules of a database", () => {
    const block: AwsBlock = aws_block(undefined, "arena");
    const PASSING = [
        "DeletionProtection: true", "BackupRetentionPeriod: 7", "StorageEncrypted: true",
        "PubliclyAccessible: false", "ManageMasterUserPassword: true",
    ];

    /** A template with one database `Db` of `type` with the given property lines. */
    function database(type: string, lines: readonly string[], parameters = ""): string {
        return `Parameters:\n  Environment: { Type: String }\n${parameters}Resources:\n` +
            `  Db:\n    Type: ${type}\n    DeletionPolicy: Snapshot\n` +
            `    UpdateReplacePolicy: Snapshot\n    Properties:\n` +
            lines.map((line) => `      ${line}\n`).join("");
    }

    /** `PASSING` with the line of one property left out or written another way. */
    function with_line(property: string, line: string | null): string[] {
        const kept = PASSING.filter((entry) => !entry.startsWith(`${property}:`));
        return line === null ? kept : [...kept, line];
    }

    const INSTANCE = "AWS::RDS::DBInstance";
    const CLUSTER = "AWS::RDS::DBCluster";
    const BACKUPS = "is a database without backups. Write `BackupRetentionPeriod` as a " +
        "literal number of days from 1 to 35, so that it can be checked here.";
    const ENCRYPTED = "is a database without `StorageEncrypted: true`. It must be the " +
        "literal true, so that it can be checked here.";
    const PRIVATE = "is a database without `PubliclyAccessible: false`. It must be the " +
        "literal false: an absent value can end as public.";
    const PASSWORD = "has its master password in the template. Write " +
        "`ManageMasterUserPassword: true`, a dynamic reference " +
        "(`{{resolve:secretsmanager:…}}`), or a `Ref` to a parameter with `NoEcho: true` and " +
        "no `Default`.";
    const DAYS = "  Days: { Type: Number, Default: 0 }\n";
    const FLAG = "  Flag: { Type: String, Default: \"false\" }\n";

    it.each([INSTANCE, CLUSTER])("passes a %s that states all four", (type) => {
        expect(template_problems(database(type, PASSING), block)).toEqual([]);
    });

    it.each([
        ["no retention period", with_line("BackupRetentionPeriod", null), "", BACKUPS],
        ["a retention period of 0", with_line("BackupRetentionPeriod",
            "BackupRetentionPeriod: 0"), "", BACKUPS],
        ["a retention period of 36", with_line("BackupRetentionPeriod",
            "BackupRetentionPeriod: 36"), "", BACKUPS],
        ["a retention period that is a reference", with_line("BackupRetentionPeriod",
            "BackupRetentionPeriod: !Ref Days"), DAYS, BACKUPS],
        ["a retention period that is a condition", with_line("BackupRetentionPeriod",
            "BackupRetentionPeriod: { \"Fn::If\": [Small, 0, 7] }"), "", BACKUPS],
        ["no encryption stated", with_line("StorageEncrypted", null), "", ENCRYPTED],
        ["encryption off", with_line("StorageEncrypted", "StorageEncrypted: false"), "",
            ENCRYPTED],
        ["encryption that is a reference", with_line("StorageEncrypted",
            "StorageEncrypted: !Ref Flag"), FLAG, ENCRYPTED],
        ["public access on", with_line("PubliclyAccessible", "PubliclyAccessible: true"), "",
            PRIVATE],
        ["public access not stated", with_line("PubliclyAccessible", null), "", PRIVATE],
        ["public access that is a reference", with_line("PubliclyAccessible",
            "PubliclyAccessible: !Ref Flag"), FLAG, PRIVATE],
        ["a literal master password", with_line("ManageMasterUserPassword",
            "MasterUserPassword: hunter2hunter2"), "", PASSWORD],
        ["a master password in a function's coat", with_line("ManageMasterUserPassword",
            "MasterUserPassword: !Sub hunter2hunter2"), "", PASSWORD],
        ["a master password that is a parameter anyone reads", with_line(
            "ManageMasterUserPassword", "MasterUserPassword: !Ref Password"),
            "  Password: { Type: String }\n", PASSWORD],
        ["a master password that is the default of a hidden parameter", with_line(
            "ManageMasterUserPassword", "MasterUserPassword: !Ref Password"),
            "  Password: { Type: String, NoEcho: true, Default: hunter2hunter2 }\n", PASSWORD],
    ])("refuses %s, for an instance and for a cluster", (_what, lines, parameters, sentence) => {
        for (const type of [INSTANCE, CLUSTER]) {
            expect(template_problems(database(type, lines, parameters), block))
                .toEqual([`Db (${type}) ${sentence}`]);
        }
    });

    it.each([
        ["a dynamic reference", "MasterUserPassword: \"{{resolve:secretsmanager:arena:" +
            "SecretString:password}}\"", ""],
        ["a dynamic reference inside `!Sub`", "MasterUserPassword: !Sub \"{{resolve:" +
            "secretsmanager:${Environment}-db:SecretString:password}}\"", ""],
        ["a hidden parameter without a default", "MasterUserPassword: { Ref: Password }",
            "  Password: { Type: String, NoEcho: true }\n"],
    ])("passes a master password that is %s", (_what, line, parameters) => {
        const lines = with_line("ManageMasterUserPassword", line);
        expect(template_problems(database(INSTANCE, lines, parameters), block)).toEqual([]);
    });

    it("asks an instance of a cluster for no public access only: the cluster carries the "
        + "rest", () => {
        const member = ["DBClusterIdentifier: !Ref Cluster", "Engine: aurora-postgresql"];
        expect(template_problems(database(INSTANCE, member), block))
            .toEqual([`Db (${INSTANCE}) ${PRIVATE}`]);
        expect(template_problems(database(INSTANCE, [...member, "PubliclyAccessible: false"]),
            block)).toEqual([]);
    });

    it("does not ask an Aurora cluster for `PubliclyAccessible`, which it does not take, "
        + "and refuses it when it is true", () => {
        const aurora = [...with_line("PubliclyAccessible", null), "Engine: aurora-postgresql"];
        expect(template_problems(database(CLUSTER, aurora), block)).toEqual([]);
        expect(template_problems(database(CLUSTER, [...aurora, "PubliclyAccessible: true"]),
            block)).toEqual([`Db (${CLUSTER}) ${PRIVATE}`]);
        // A cluster whose engine cannot be read is asked: it may be a Multi-AZ DB cluster.
        const unread = [...with_line("PubliclyAccessible", null), "Engine: !Ref Engine"];
        expect(template_problems(database(CLUSTER, unread), block))
            .toEqual([`Db (${CLUSTER}) ${PRIVATE}`]);
    });

    const CONDITION = "Conditions:\n  IsProd: !Equals [!Ref Environment, prod]\n";

    it("passes a condition whose two branches are both literals that pass", () => {
        // One file serves every environment: prod keeps two weeks, the others one day.
        const short = with_line(
            "BackupRetentionPeriod", "BackupRetentionPeriod: !If [IsProd, 14, 1]",
        );
        expect(template_problems(CONDITION + database(INSTANCE, short), block)).toEqual([]);
        // The long form, and the same for the two other rules that ask for a literal.
        const long = [
            "DeletionProtection: true", "ManageMasterUserPassword: true",
            "BackupRetentionPeriod: { \"Fn::If\": [IsProd, 14, 1] }",
            "StorageEncrypted: !If [IsProd, true, true]",
            "PubliclyAccessible: !If [IsProd, false, false]",
        ];
        expect(template_problems(CONDITION + database(CLUSTER, long), block)).toEqual([]);
    });

    it.each([
        ["one branch is 0 days", "BackupRetentionPeriod", "!If [IsProd, 14, 0]", BACKUPS],
        ["one branch is a function", "BackupRetentionPeriod", "!If [IsProd, 14, !Ref Days]",
            BACKUPS],
        ["one branch is no value", "BackupRetentionPeriod",
            "!If [IsProd, 14, !Ref \"AWS::NoValue\"]", BACKUPS],
        ["a condition inside a condition", "BackupRetentionPeriod",
            "!If [IsProd, 14, !If [IsProd, 7, 1]]", BACKUPS],
        ["it has one branch only", "BackupRetentionPeriod", "!If [IsProd, 14]",
            BACKUPS],
        ["one branch is not encrypted", "StorageEncrypted", "!If [IsProd, true, false]",
            ENCRYPTED],
        ["one branch is public", "PubliclyAccessible", "!If [IsProd, false, true]", PRIVATE],
    ])("refuses a condition when %s", (_name, property, value, sentence) => {
        const lines = with_line(property, `${property}: ${value}`);
        expect(template_problems(CONDITION + DAYS + database(INSTANCE, lines), block))
            .toEqual([`Db (${INSTANCE}) ${sentence}`]);
    });

    it("lists every broken rule at once, each with the logical id", () => {
        expect(template_problems(database(INSTANCE, ["MasterUserPassword: hunter2hunter2"]),
            block)).toEqual([
            `Db (${INSTANCE}) is a database without \`DeletionProtection: true\`. It must be ` +
                "the literal true, so that it can be checked here.",
            `Db (${INSTANCE}) ${BACKUPS}`, `Db (${INSTANCE}) ${ENCRYPTED}`,
            `Db (${INSTANCE}) ${PRIVATE}`, `Db (${INSTANCE}) ${PASSWORD}`,
        ]);
    });
});
