// Goal: the `aws:` block's bounds and defaults, and what a plan's records say in words.
// Method: the pure functions of `aws.ts`, `plans.ts` and `outputs.ts` on values written
// here.
import { describe, expect, it } from "vitest";
import { looks_secret, shown_outputs } from "../daemon/outputs.js";
import { aws_block, block_problems, stack_name } from "./aws.js";
import { counts_sentence, plan_of, stack_state, type AwsPlanItem } from "./plans.js";

function messages(block: Parameters<typeof block_problems>[0], project = "arena"): string[] {
    return block_problems(block, project, ["server"]).map((problem) => problem.message);
}

describe("the block's defaults", () => {
    it("is one protected `prod`, the project's name as prefix, and a small allow-list", () => {
        const block = aws_block(undefined, "arena");
        expect(block).toMatchObject({
            region: "", prefix: "arena", template: null, tags: {},
            environments: [{ name: "prod", protected: true }],
        });
        expect(block.resources).toContain("AWS::RDS::");
        expect(block.data).toEqual([
            "AWS::RDS::DBInstance", "AWS::RDS::DBCluster", "AWS::DynamoDB::Table",
            "AWS::S3::Bucket", "AWS::EFS::FileSystem",
        ]);
        expect(stack_name(block, "prod")).toBe("arena-prod");
    });

    it("reads what the file states, and an environment is protected unless it says false", () => {
        const block = aws_block({
            prefix: "ar", region: "eu-west-1",
            environments: { staging: { protected: false }, prod: null, demo: {} },
            template: { repo: "server", path: "infra/arena.yaml" },
            tags: { team: "games" }, resources: ["AWS::RDS::"], data: ["AWS::RDS::DBInstance"],
        }, "arena");
        expect(block.environments).toEqual([
            { name: "staging", protected: false }, { name: "prod", protected: true },
            { name: "demo", protected: true },
        ]);
        expect(stack_name(block, "staging")).toBe("ar-staging");
        expect(block.template).toEqual({ repo: "server", path: "infra/arena.yaml" });
    });
});

describe("the block's problems", () => {
    it("takes a whole block that is within its bounds", () => {
        expect(messages({
            region: "us-east-1", prefix: "arena",
            environments: { staging: { protected: false }, prod: { protected: true } },
            template: { repo: "server", path: "infra/arena.yaml" }, tags: { team: "games" },
            resources: ["AWS::RDS::", "AWS::EC2::SecurityGroup"], data: ["AWS::RDS::DBInstance"],
        })).toEqual([]);
    });

    it.each([
        [{ prefix: "Arena" }, "`aws.prefix` must be a lower-case letter"],
        [{ region: "virginia" }, "`aws.region` must be a region name"],
        [{ environments: {} }, "`aws.environments` must be a mapping of 1 to 8 environments"],
        [{ environments: { Prod: {} } }, "`aws.environments.Prod`: a name is a lower-case letter"],
        [{ environments: { prod: { protect: true } } },
            "`aws.environments.prod` has one key, `protected`"],
        [{ template: { repo: "web", path: "infra/arena.yaml" } },
            "`aws.template.repo` must be a key of `repos` (server)"],
        [{ template: { repo: "server", path: "../arena.yaml" } },
            "`aws.template.path` must be a path inside the repo"],
        [{ template: { repo: "server", path: "infra/arena.tf" } },
            "`aws.template.path` must be a path inside the repo"],
        [{ tags: { "spinner:project": "x" } }, "`aws.tags.spinner:project`: a key has"],
        [{ resources: ["RDS"] }, "`aws.resources[0]` must be a resource type or a prefix"],
        [{ data: [] }, "`aws.data` must be a list of 1 to 32 resource types"],
        [{ profile: "personal" }, "`aws.profile` is not a key of the block"],
        [{ tags: { owner: "arn:aws:iam::111122223333:user/sam" } },
            "`aws` holds an account id or an ARN"],
    ])("refuses %j", (block, sentence) => {
        expect(messages(block).join(" | ")).toContain(sentence);
    });

    it("asks for a prefix when the project's name cannot be one", () => {
        expect(messages({}, "3d-arena")).toEqual([
            '`aws.prefix` is needed: the project\'s name "3d-arena" cannot start a cloud ' +
                "stack's name (a lower-case letter, then at most 19 letters, digits and dashes)",
        ]);
        expect(messages({ prefix: "arena3d" }, "3d-arena")).toEqual([]);
    });
});

describe("a plan in words", () => {
    const item = (action: AwsPlanItem["action"], replaced: AwsPlanItem["replaced"] = "false") => (
        { id: "X", type: "AWS::S3::Bucket", action, replaced }
    );

    it("counts adds, changes, replacements and removals", () => {
        expect(counts_sentence([item("add"), item("add"), item("change"),
            item("change", "true"), item("change", "conditional"), item("remove")]))
            .toBe("2 adds, 1 change, 2 replacements, 1 removal.");
        expect(counts_sentence([])).toBe("no add, no change, no replacement, no removal.");
    });

    it("words CloudFormation's status as one of four states", () => {
        expect(["", "REVIEW_IN_PROGRESS", "CREATE_COMPLETE", "UPDATE_COMPLETE",
            "UPDATE_IN_PROGRESS", "UPDATE_COMPLETE_CLEANUP_IN_PROGRESS", "ROLLBACK_COMPLETE",
            "UPDATE_ROLLBACK_COMPLETE", "CREATE_FAILED"].map(stack_state)).toEqual([
            "none", "none", "ok", "ok", "in-progress", "in-progress", "failed", "failed",
            "failed",
        ]);
    });

    it("reads a stored plan, and nothing that is not one", () => {
        expect(plan_of({ id: "p-1", project: "arena", state: "waiting" })).toMatchObject({
            id: "p-1", state: "waiting", items: [], asked_by: { kind: "operator" },
        });
        expect(plan_of({ id: "x", project: "arena", state: "waiting" })).toBeNull();
        expect(plan_of({ id: "p-1", project: "arena", state: "dancing" })).toBeNull();
    });
});

describe("an output that looks like a secret", () => {
    it.each([
        ["DbPassword", "x"], ["db_password", "x"], ["ApiToken", "x"], ["SigningSecret", "x"],
        ["AccessKey", "x"], ["Endpoint", "postgres://arena:hunter2@db.example:5432/arena"],
        ["Note", "key AKIAIOSFODNN7EXAMPLE was made"], ["Cert", "-----BEGIN PRIVATE KEY-----"],
    ])("is hidden: %s", (key, value) => {
        expect(looks_secret(key, value)).toBe(true);
    });

    it.each([
        ["DbHost", "arena.example.rds.amazonaws.com"], ["DbPort", "5432"],
        ["DbSecretArn", "arn:aws:secretsmanager:us-east-1:111122223333:secret:arena"],
        ["SecretName", "arena/prod/db"], ["KeyId", "1234"],
    ])("is shown as it is: %s", (key, value) => {
        expect(looks_secret(key, value)).toBe(false);
    });

    it("keeps the key of a hidden output and never its value", () => {
        expect(shown_outputs([
            { key: "DbHost", value: "arena.example" }, { key: "DbPassword", value: "hunter2" },
        ])).toEqual([
            { key: "DbHost", value: "arena.example", hidden: false },
            { key: "DbPassword", value: "", hidden: true },
        ]);
    });
});
