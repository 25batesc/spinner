// The rules a project's infrastructure file passes before AWS is asked anything. A plan
// that breaks one is refused with a sentence that names the resource, and no change set is
// made. The rules are Spinner's own: they stop a mistake in a template, and they are what
// stands where a role with fewer rights would stand if the project had more than one
// profile. Each property and policy name below was read in AWS's public documentation on
// 2026-12-04, and the four rules of a database on 2026-12-05; the page is named beside it.
import { createHash } from "node:crypto";
import { YAMLMap, parseDocument, visit } from "yaml";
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
 * the YAML parser does not know. Each becomes the long form it stands for (`{ Ref: … }`,
 * `{ "Fn::Sub": … }`), so that a rule tells a function from a literal: `!Ref Days` is not
 * the string "Days". JSON is YAML, so one parser reads both.
 */
function parsed(text: string): Mapping | string {
    const document = parseDocument(text, { logLevel: "silent" });
    if (document.errors.length > 0) {
        return `the template is not YAML or JSON: ${document.errors[0]?.message.split("\n")[0]}`;
    }
    visit(document, {
        Node(_key, node) {
            const { tag } = node;
            if (tag === undefined || !/^![A-Za-z]/.test(tag)) {
                return undefined;
            }
            // The tag is taken off first: the visit goes on into the node that is answered.
            delete node.tag;
            const long = new YAMLMap();
            long.set(tag === "!Ref" || tag === "!Condition" ? tag.slice(1) : `Fn::${tag.slice(1)}`,
                node);
            return long;
        },
    });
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

/** The two types the four rules of a database below are for. */
const INSTANCE = "AWS::RDS::DBInstance";
const CLUSTER = "AWS::RDS::DBCluster";
/** `BackupRetentionPeriod`, both pages: "Must be a value from 0 to 35" and "from 1 to 35". */
const BACKUP_DAYS_MAX = 35;

/**
 * A dynamic reference to a secret, as the whole of a string or inside a function's text.
 * CloudFormation User Guide, "Get values stored in other services using dynamic
 * references": the form is `{{resolve:service-name:reference-key}}`. The two service names
 * that hold a secret, `secretsmanager` and `ssm-secure`, are from memory.
 */
const WHOLE_SECRET_REFERENCE = /^\{\{resolve:(secretsmanager|ssm-secure):[^{}]+\}\}$/;
/** Inside `Fn::Sub` or `Fn::Join` the reference's key may hold a `${…}` of its own. */
const SECRET_REFERENCE_START = /\{\{resolve:(secretsmanager|ssm-secure):/;

/**
 * True for a master password that is no secret of the project's repo: none, a dynamic
 * reference to a secret, or a `Ref` to a parameter with `NoEcho: true` and no `Default`
 * (a default would be the password, written in the file). Any other function is refused:
 * the plugin evaluates none, and `!Sub hunter2` is a literal in a function's coat.
 */
function password_is_kept_out(value: PluginJson | undefined, parameters: Mapping): boolean {
    if (value === undefined) {
        return true;
    }
    if (typeof value === "string") {
        return WHOLE_SECRET_REFERENCE.test(value);
    }
    if (!is_mapping(value)) {
        return false;
    }
    const parameter = typeof value["Ref"] === "string" ? parameters[value["Ref"]] : undefined;
    if (is_mapping(parameter)) {
        const hidden = parameter["NoEcho"] === true || parameter["NoEcho"] === "true";
        return hidden && parameter["Default"] === undefined;
    }
    const text = value["Fn::Sub"] ?? value["Fn::Join"];
    return text !== undefined && SECRET_REFERENCE_START.test(JSON.stringify(text));
}

/**
 * The four rules of a database, for `AWS::RDS::DBInstance` and `AWS::RDS::DBCluster`
 * (CloudFormation Template Reference, the page of each type). Each asks for a literal: the
 * plugin evaluates no function, Spinner passes one parameter only, and a rule that
 * `!Ref` of a parameter whose default is the bad value passes is not a rule. So a value
 * given through `Ref` or any other function is refused like an absent one. One function
 * is read: `Fn::If` with two literal branches, where both branches must pass (`branches`),
 * so that one file can keep two weeks of backups in `prod` and one day elsewhere.
 *
 * Backups, `BackupRetentionPeriod`: a literal number of days from 1 to 35. The instance's
 * page: "Setting this parameter to 0 disables automated backups", "Default: 1"; the
 * cluster's: "Default: 1", "Must be a value from 1 to 35". An absent value is refused all
 * the same: the default is the page's for a new database, and the rule holds only what
 * the file says. An instance of an Aurora cluster is not asked: "Not applicable. The
 * retention period for automated backups is managed by the DB cluster."
 *
 * Encryption, `StorageEncrypted`: the literal true. The instance's page: "By default, it
 * isn't encrypted." An instance of a cluster is not asked: "Not applicable. The
 * encryption for DB instances is managed by the DB cluster." Both pages say not to
 * specify the property for a database made from a snapshot or another database, which
 * inherits it; such a database does not pass, because the file does not show what it
 * inherits.
 *
 * Public access, `PubliclyAccessible`: the literal false. The instance's page: "The
 * default behavior value depends on your VPC setup and the database subnet group", so an
 * absent value can end as public, and it is refused; an instance of a cluster is asked
 * too. The cluster's page: "Valid for Cluster Type: Multi-AZ DB clusters only" and "If
 * DBSubnetGroup isn't specified, PubliclyAccessible defaults to true", so a cluster is
 * asked unless its `Engine` is a literal that starts with `aurora` (the engine names are
 * from memory): an Aurora cluster does not take the property, and its instances carry it.
 *
 * The master password, `MasterUserPassword`: never a value in the file; see
 * `password_is_kept_out`.
 */
/**
 * The values a property can end with, when the file shows them all: a literal is itself,
 * and `Fn::If` with two literal branches is its two branches, whatever the condition (the
 * plugin does not evaluate it, so a rule asks both). Anything else has no values here: an
 * absent property, another function, a branch that is a function or `AWS::NoValue`, a
 * condition inside a condition. The operator, asked whether such a condition may pass a
 * rule (2026-12-06): "you choose."
 */
function branches(value: PluginJson | undefined): PluginJson[] {
    if (value === undefined) {
        return [];
    }
    if (!is_mapping(value) && !Array.isArray(value)) {
        return [value];
    }
    const choice = is_mapping(value) ? value["Fn::If"] : undefined;
    if (!Array.isArray(choice) || choice.length !== 3 || Object.keys(value).length !== 1) {
        return [];
    }
    const [, first, second] = choice;
    const literal = (entry: PluginJson | undefined): entry is string | number | boolean =>
        typeof entry === "string" || typeof entry === "number" || typeof entry === "boolean";
    return literal(first) && literal(second) ? [first, second] : [];
}

/** True when the file shows every value of the property and each one passes `rule`. */
function every_branch(
    value: PluginJson | undefined,
    rule: (entry: PluginJson) => boolean,
): boolean {
    const values = branches(value);
    return values.length > 0 && values.every(rule);
}

function database_problems(
    id: string,
    type: string,
    properties: Mapping,
    parameters: Mapping,
): string[] {
    if (type !== INSTANCE && type !== CLUSTER) {
        return [];
    }
    const named = `${id} (${type})`;
    const problems: string[] = [];
    const member = type === INSTANCE && properties["DBClusterIdentifier"] !== undefined;
    const backed_up = every_branch(properties["BackupRetentionPeriod"], (days) =>
        typeof days === "number" && Number.isInteger(days) && days >= 1 &&
        days <= BACKUP_DAYS_MAX);
    if (!member && !backed_up) {
        problems.push(`${named} is a database without backups. Write ` +
            `\`BackupRetentionPeriod\` as a literal number of days from 1 to ` +
            `${BACKUP_DAYS_MAX}, so that it can be checked here.`);
    }
    const encrypted = every_branch(properties["StorageEncrypted"], (entry) => entry === true);
    if (!member && !encrypted) {
        problems.push(`${named} is a database without \`StorageEncrypted: true\`. It must ` +
            "be the literal true, so that it can be checked here.");
    }
    const engine = properties["Engine"];
    const aurora_cluster = type === CLUSTER && typeof engine === "string" &&
        engine.startsWith("aurora");
    const access = properties["PubliclyAccessible"];
    const kept_private = every_branch(access, (entry) => entry === false);
    if (!kept_private && !(aurora_cluster && access === undefined)) {
        problems.push(`${named} is a database without \`PubliclyAccessible: false\`. It ` +
            "must be the literal false: an absent value can end as public.");
    }
    if (!password_is_kept_out(properties["MasterUserPassword"], parameters)) {
        problems.push(`${named} has its master password in the template. Write ` +
            "`ManageMasterUserPassword: true`, a dynamic reference " +
            "(`{{resolve:secretsmanager:…}}`), or a `Ref` to a parameter with `NoEcho: " +
            "true` and no `Default`.");
    }
    return problems;
}

/**
 * Why a template is refused before AWS is asked, one sentence each, every broken rule at
 * once; empty when it passes. The rules: it is at most `TEMPLATE_BYTES_MAX` bytes, it is a
 * mapping with `Resources` and the `Environment` parameter, every resource type starts
 * with an entry of the block's `resources`, every resource whose type is in the block's
 * `data` has both policies set to keep it, and every database has its deletion protection
 * on, its backups on, its storage encrypted, no public access, and no password in the file.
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
        const properties = is_mapping(resource["Properties"]) ? resource["Properties"] : {};
        problems.push(...database_problems(id, type, properties,
            is_mapping(parameters) ? parameters : {}));
    }
    return problems;
}
