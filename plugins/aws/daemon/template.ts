// The rules a project's infrastructure file passes before AWS is asked anything. A plan
// that breaks one is refused with a sentence that names the resource, and no change set is
// made. The rules are Spinner's own: they stop a mistake in a template, and they are what
// stands where a role with fewer rights would stand if the project had more than one
// profile. Each property and policy name below was read in AWS's public documentation on
// 2026-12-04; the page is named beside it.
import { createHash } from "node:crypto";
import { parseDocument } from "yaml";
import type { PluginJson } from "@spinner/protocol";
import type { AwsBlock } from "../protocol/aws.js";

/**
 * The largest template body CloudFormation takes in a request. AWS CloudFormation User
 * Guide, "Understand CloudFormation quotas", row "Template body size in a request": "The
 * maximum size of a template body that you can pass in a CreateStack, UpdateStack, or
 * ValidateTemplate request. 51,200 bytes". The AWS CLI reference says the same of
 * `create-change-set --template-body`.
 */
export const TEMPLATE_BYTES_MAX = 51_200;

/** Resources of one template that are checked; CloudFormation's own quota is 500. */
const RESOURCES_MAX = 500;

/**
 * The parameter every template declares: Spinner passes the environment's name in it, so
 * one file serves every environment.
 */
export const ENVIRONMENT_PARAMETER = "Environment";

/**
 * The values of `DeletionPolicy` and `UpdateReplacePolicy` that keep what a data resource
 * holds. CloudFormation Template Reference, "DeletionPolicy attribute": "To keep a
 * resource when its stack is deleted, specify Retain for that resource. You can use Retain
 * for any resource", and `Snapshot`: "For resources that support snapshots, CloudFormation
 * creates a snapshot for the resource before deleting it." The same page lists the types
 * that support snapshots; the two below are the ones of them this plugin treats as data by
 * default. "UpdateReplacePolicy attribute" has the same two options for a replacement.
 * `RetainExceptOnCreate` is a third option of `DeletionPolicy` only; it is not accepted
 * here, so that both policies of a data resource say the same thing.
 */
const KEEPING_POLICIES: readonly string[] = ["Retain", "Snapshot"];
const SNAPSHOT_TYPES: readonly string[] = [
    "AWS::RDS::DBInstance", "AWS::RDS::DBCluster", "AWS::DocDB::DBCluster", "AWS::EC2::Volume",
    "AWS::ElastiCache::CacheCluster", "AWS::ElastiCache::ReplicationGroup",
    "AWS::Neptune::DBCluster", "AWS::Redshift::Cluster",
];

/**
 * The property that protects a database from deletion, by resource type. CloudFormation
 * Template Reference: `AWS::RDS::DBInstance` and `AWS::RDS::DBCluster`, property
 * `DeletionProtection` ("The database can't be deleted when deletion protection is
 * enabled. By default, deletion protection isn't enabled."); `AWS::DynamoDB::Table`,
 * property `DeletionProtectionEnabled` ("Determines if a table is protected from deletion
 * ... This setting is disabled by default.").
 */
const DELETION_PROTECTION: Readonly<Record<string, string>> = {
    "AWS::RDS::DBInstance": "DeletionProtection",
    "AWS::RDS::DBCluster": "DeletionProtection",
    "AWS::DynamoDB::Table": "DeletionProtectionEnabled",
};

/** The SHA-256 of a template's text, as the plan records it. */
export function template_hash(text: string): string {
    return createHash("sha256").update(text).digest("hex");
}

interface Mapping {
    [key: string]: PluginJson;
}

function is_mapping(value: PluginJson | undefined): value is Mapping {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The template as data. CloudFormation's short forms (`!Ref`, `!Sub`, `!GetAtt`) are tags
 * the YAML parser does not know; it reads what follows one as the plain value, which is
 * enough here: every rule below asks for a literal. JSON is YAML, so one parser reads both.
 */
function parsed(text: string): Mapping | string {
    const document = parseDocument(text, { logLevel: "silent" });
    if (document.errors.length > 0) {
        return `the template is not YAML or JSON: ${document.errors[0]?.message.split("\n")[0]}`;
    }
    // SAFETY: the YAML parser answers JSON values.
    const value = document.toJS() as PluginJson;
    return is_mapping(value) ? value : "the template is not a mapping";
}

function policy_problem(id: string, type: string, resource: Mapping): string | null {
    for (const policy of ["DeletionPolicy", "UpdateReplacePolicy"]) {
        const stated = resource[policy];
        const keeps = typeof stated === "string" && KEEPING_POLICIES.includes(stated) &&
            (stated !== "Snapshot" || SNAPSHOT_TYPES.includes(type));
        if (!keeps) {
            const snapshot = SNAPSHOT_TYPES.includes(type) ? " or Snapshot" : "";
            return `${id} (${type}) holds data and has no \`${policy}\` of Retain${snapshot}.`;
        }
    }
    return null;
}

function protection_problem(id: string, type: string, resource: Mapping): string | null {
    const property = DELETION_PROTECTION[type];
    const properties = is_mapping(resource["Properties"]) ? resource["Properties"] : {};
    // An instance of a cluster: the documentation says the setting "doesn't apply to
    // Amazon Aurora DB instances"; the cluster carries it, and the cluster is checked.
    const in_cluster = type === "AWS::RDS::DBInstance" &&
        properties["DBClusterIdentifier"] !== undefined;
    if (property === undefined || in_cluster || properties[property] === true) {
        return null;
    }
    return `${id} (${type}) is a database without \`${property}: true\`. It must be the ` +
        "literal true, so that it can be checked here.";
}

/**
 * Why a template is refused before AWS is asked, one sentence each; empty when it passes.
 * The rules: it is at most `TEMPLATE_BYTES_MAX` bytes, it is a mapping with `Resources`
 * and the `Environment` parameter, every resource type starts with an entry of the block's
 * `resources`, every resource whose type is in the block's `data` has both policies set to
 * keep it, and every database has its deletion protection on.
 */
export function template_problems(text: string, block: AwsBlock): string[] {
    const bytes = Buffer.byteLength(text);
    if (bytes > TEMPLATE_BYTES_MAX) {
        return [`The template has ${bytes} bytes; CloudFormation takes at most ` +
            `${TEMPLATE_BYTES_MAX} in a request.`];
    }
    const template = parsed(text);
    if (typeof template === "string") {
        return [`${template.charAt(0).toUpperCase()}${template.slice(1)}.`];
    }
    const resources = template["Resources"];
    if (!is_mapping(resources) || Object.keys(resources).length === 0) {
        return ["The template has no `Resources`."];
    }
    const problems: string[] = [];
    const parameters = template["Parameters"];
    if (!is_mapping(parameters) || !is_mapping(parameters[ENVIRONMENT_PARAMETER])) {
        problems.push(`The template has no \`${ENVIRONMENT_PARAMETER}\` parameter. Spinner ` +
            "passes the environment's name in it, so one file serves every environment.");
    }
    const entries = Object.entries(resources);
    if (entries.length > RESOURCES_MAX) {
        return [`The template has ${entries.length} resources; at most ${RESOURCES_MAX}.`];
    }
    for (const [id, resource] of entries) {
        const type = is_mapping(resource) ? resource["Type"] : undefined;
        if (!is_mapping(resource) || typeof type !== "string") {
            problems.push(`${id} has no \`Type\`.`);
            continue;
        }
        if (!block.resources.some((allowed) => type.startsWith(allowed))) {
            problems.push(`${id} is a ${type}, which \`aws.resources\` of the project file ` +
                `does not allow (${block.resources.join(", ")}).`);
            continue;
        }
        if (block.data.includes(type)) {
            const policy = policy_problem(id, type, resource);
            if (policy !== null) {
                problems.push(policy);
            }
        }
        const protection = protection_problem(id, type, resource);
        if (protection !== null) {
            problems.push(protection);
        }
    }
    return problems;
}
