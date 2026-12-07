// The kinds of resource the live view reads beside the project's own cloud stacks, as one
// table: the command, where the list is in its answer, how one entry becomes a row, and,
// where the command can be asked for ids, how it is asked for the pinned things alone.
// Adding a kind is one entry. Every command here reads and none changes anything: the
// guard's own rule for an agent's shell (`guard.ts`) lets each of them run, and the tests
// hold every recorded call against it.
//
// The name of each command, its options and the fields of its answer were read on
// 2026-12-07 in the AWS CLI command reference, version 2.43.3, at
// https://docs.aws.amazon.com/cli/latest/reference/<service>/<operation>.html, section
// "Output"; each entry names its page. From memory, and not in those pages:
//   - that a call with `--max-items` answers `NextToken` at the top when it left entries
//     out (the user guide's page on pagination says so; it was not read again);
//   - that the commands of a global service (CloudFront, Route 53, and S3's bucket list)
//     run with any `--region` of the profile's partition;
//   - AWS's words for a state (`running`, `available`, `ACTIVE`, `Deployed`): the UI
//     half reads a word it does not know as a state to look at, with the word as it is;
//   - what CloudFormation gives as the physical id of each resource type, by which a
//     resource of a Spinner stack is left out of these lists;
//   - the CLI's words for a refused call (`AccessDenied`, `UnauthorizedOperation`);
//   - that a filter on ids, and Elastic Beanstalk's `--environment-names`, answer the
//     things that exist and no error for an id that is gone. The pages say only that the
//     answer is restricted to the named things.
// The filters were read in the same reference on 2026-12-07: `--filters` with the
// shorthand `Name=<name>,Values=<a>,<b>` and the names `instance-id`
// (ec2/describe-instances), `db-instance-id` (rds/describe-db-instances) and
// `db-cluster-id` (rds/describe-db-clusters), and `--environment-names`
// (elasticbeanstalk/describe-environments). EC2's `--instance-ids` and RDS's
// `--db-instance-identifier` are not used: the first is remembered to fail the whole call
// for one id that is gone, and the second takes one identifier.
// No tag is read but an EC2 instance's `Name`, which is its name; no other tag's key or
// value leaves this file. None of these answers holds a password; RDS answers the master
// user's name and the ARN of its secret, and neither is read here.
import type { PluginBlock, PluginJson } from "@spinner/protocol";
import { LIVE_ITEMS_MAX, type AwsLiveItem } from "../protocol/live.js";

/** Clusters of ECS whose services are read, and services read of one cluster. */
const ECS_CLUSTERS_MAX = 5;
/** `ecs describe-services` takes at most 10 services in one call (its page, `--services`). */
const ECS_SERVICES_MAX = 10;
/** `apprunner list-services` is not paginated by the CLI: its own `--max-results` is 1 to 20. */
const APPRUNNER_RESULTS_MAX = 20;

const MAX_ITEMS: readonly string[] = ["--max-items", String(LIVE_ITEMS_MAX)];
/**
 * An id that is handed on as an argument of a filter: letters, digits, `.`, `_` and `-`,
 * and a letter or a digit first, so that it is never read as an option or as two values.
 */
const FILTER_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** `--filters Name=<name>,Values=<a>,<b>`: the things with these ids and no other. */
function filter(name: string): (ids: readonly string[]) => readonly string[] {
    return (ids) => ["--filters", `Name=${name},Values=${ids.join(",")}`];
}

function record(value: PluginJson | undefined): PluginBlock {
    return typeof value === "object" && value !== null && !Array.isArray(value) ? value : {};
}

function text(value: PluginJson | undefined): string {
    return typeof value === "string" ? value : "";
}

function count(value: PluginJson | undefined): string {
    return typeof value === "number" ? String(value) : "?";
}

function entries(value: PluginJson | undefined): PluginJson[] {
    return Array.isArray(value) ? value : [];
}

/** The parts that hold something, joined as one detail. */
function detail(...parts: string[]): string {
    return parts.filter((part) => part !== "").join(" · ");
}

/** The last part of an ARN or a path, as `api` of `…:service/shop/api`. */
function last_part(value: string): string {
    return value.split("/").at(-1) ?? value;
}

/** `2026-11-20`, of a time AWS writes in ISO 8601. */
function day(value: PluginJson | undefined): string {
    return text(value).slice(0, 10);
}

/** One call's answer, or why there is none. */
export type Asked = { ok: true; json: PluginBlock } | { ok: false; problem: string };

/** Runs one read with the project's profile and region; `live.ts` bounds it. */
export type Ask = (args: readonly string[]) => Promise<Asked>;

/** The rows of one kind, or why it could not be read. */
export type Listed =
    | { ok: true; items: AwsLiveItem[]; more: boolean }
    | { ok: false; problem: string };

/** A kind that one command lists. */
interface Listing {
    /** The arguments after `aws`: the service, the operation and the bound on its list. */
    args: readonly string[];
    /** Where the list is in the answer: each key is read in every entry of the one before. */
    list: readonly string[];
    item(entry: PluginBlock): AwsLiveItem;
    /** The arguments that ask for the things with these ids alone; absent where none can. */
    only?: (ids: readonly string[]) => readonly string[];
}

export interface Kind {
    id: string;
    label: string;
    /** One thing of the kind in one word, as `database`: what a pinned row says. */
    word: string;
    /** True for a kind without a region. */
    global: boolean;
    /** One command, or a read of several steps. */
    read: Listing | ((ask: Ask) => Promise<Listed>);
}

/** The entries at `path` of an answer, through every list on the way. */
export function entries_at(json: PluginBlock, path: readonly string[]): PluginBlock[] {
    let found: PluginJson[] = [json];
    for (const key of path) {
        found = found.flatMap((entry) => {
            const value = record(entry)[key];
            return Array.isArray(value) ? value : value === undefined ? [] : [value];
        });
    }
    return found.map(record);
}

/** True when a call's answer says that it left entries out. */
export function cut_short(json: PluginBlock): boolean {
    return text(json["NextToken"]) !== "" || text(json["nextPageToken"]) !== "";
}

/**
 * The rows of a kind. With `ids`, the pinned things, the command is asked for those alone
 * where it can be; a kind whose command cannot, and an id that does not read as one, get
 * the kind's whole list.
 */
export async function list_kind(
    kind: Kind,
    ask: Ask,
    ids: readonly string[] = [],
): Promise<Listed> {
    const { read } = kind;
    if (typeof read === "function") {
        return read(ask);
    }
    const only = ids.length > 0 && ids.every((id) => FILTER_ID.test(id))
        ? read.only : undefined;
    const asked = await ask(only === undefined ? read.args : [...read.args, ...only(ids)]);
    if (!asked.ok) {
        return asked;
    }
    const found = entries_at(asked.json, read.list);
    return {
        ok: true, items: found.slice(0, LIVE_ITEMS_MAX).map(read.item),
        more: cut_short(asked.json) || found.length > LIVE_ITEMS_MAX,
    };
}

/** An instance's `Name` tag, the one tag this file reads; empty without one. */
function name_tag(instance: PluginBlock): string {
    const tag = entries(instance["Tags"]).map(record).find((entry) => entry["Key"] === "Name");
    return text(tag?.["Value"]);
}

/**
 * The services of the first clusters, in three steps: `ecs list-clusters`, then per
 * cluster `ecs list-services` and `ecs describe-services` (pages `ecs/list-clusters`:
 * `clusterArns`; `ecs/list-services`: `serviceArns`; `ecs/describe-services`:
 * `services[]` with `serviceName`, `serviceArn`, `status`, `runningCount`,
 * `desiredCount`). At most `ECS_CLUSTERS_MAX` clusters and `ECS_SERVICES_MAX` services of
 * each: 1 + 2 × 5 calls. An ARN is handed on as an argument only when it reads as one.
 */
/**
 * A service's state. ECS calls a service `ACTIVE` while fewer of its tasks run than it
 * wants, also none: for the operator that is a state to look at, so it gets its own words
 * and with them the mark of such a state. The counts stay in the detail.
 */
function ecs_state(service: Record<string, PluginJson>): string {
    const status = text(service["status"]);
    const running = service["runningCount"];
    const desired = service["desiredCount"];
    const short = typeof running === "number" && typeof desired === "number" && running < desired;
    return status === "ACTIVE" && short ? "not all running" : status;
}

async function ecs_services(ask: Ask): Promise<Listed> {
    const clusters = await ask(["ecs", "list-clusters", "--max-items", String(ECS_CLUSTERS_MAX)]);
    if (!clusters.ok) {
        return clusters;
    }
    const is_arn = (value: string): boolean => value.startsWith("arn:");
    const arns = entries(clusters.json["clusterArns"]).map(text).filter(is_arn)
        .slice(0, ECS_CLUSTERS_MAX);
    const read = await Promise.all(arns.map(async (cluster): Promise<Listed> => {
        const listed = await ask(["ecs", "list-services", "--cluster", cluster, "--max-items",
            String(ECS_SERVICES_MAX)]);
        if (!listed.ok) {
            return listed;
        }
        const services = entries(listed.json["serviceArns"]).map(text).filter(is_arn)
            .slice(0, ECS_SERVICES_MAX);
        if (services.length === 0) {
            return { ok: true, items: [], more: false };
        }
        const described = await ask(["ecs", "describe-services", "--cluster", cluster,
            "--services", ...services]);
        if (!described.ok) {
            return described;
        }
        const items = entries_at(described.json, ["services"]).map((service) => ({
            id: text(service["serviceArn"]),
            name: text(service["serviceName"]),
            state: ecs_state(service),
            detail: detail(`${count(service["runningCount"])} of ` +
                `${count(service["desiredCount"])} running`, `cluster ${last_part(cluster)}`),
        }));
        return { ok: true, items, more: cut_short(listed.json) };
    }));
    const items: AwsLiveItem[] = [];
    let more = cut_short(clusters.json);
    for (const cluster of read) {
        if (!cluster.ok) {
            return cluster;
        }
        items.push(...cluster.items);
        more ||= cluster.more;
    }
    return { ok: true, items: items.slice(0, LIVE_ITEMS_MAX), more };
}

/** The id of the kind that lists the account's cloud stacks; Spinner's own leave it. */
export const STACKS_KIND = "cloudformation";

export const KINDS: readonly Kind[] = [
    {
        // cloudformation/describe-stacks: `Stacks[]` with `StackName`, `StackStatus`.
        id: STACKS_KIND, label: "CloudFormation stacks", word: "stack", global: false,
        read: {
            args: ["cloudformation", "describe-stacks", ...MAX_ITEMS],
            list: ["Stacks"],
            item: (stack) => ({
                id: text(stack["StackName"]), name: text(stack["StackName"]),
                state: text(stack["StackStatus"]), detail: "",
            }),
        },
    },
    {
        // ec2/describe-instances: `Reservations[].Instances[]` with `InstanceId`,
        // `InstanceType`, `State.Name`, `PublicIpAddress`, `PublicDnsName`, `Tags[]`.
        id: "ec2", label: "EC2 instances", word: "server", global: false,
        read: {
            args: ["ec2", "describe-instances", ...MAX_ITEMS],
            list: ["Reservations", "Instances"],
            only: filter("instance-id"),
            item: (instance) => ({
                id: text(instance["InstanceId"]),
                name: name_tag(instance) || text(instance["InstanceId"]),
                state: text(record(instance["State"])["Name"]),
                detail: detail(text(instance["InstanceType"]),
                    text(instance["PublicIpAddress"]) || text(instance["PublicDnsName"])),
            }),
        },
    },
    {
        // rds/describe-db-instances: `DBInstances[]` with `DBInstanceIdentifier`,
        // `DBInstanceStatus`, `Engine`, `EngineVersion`, `DBInstanceClass`,
        // `Endpoint.Address`.
        id: "rds-instances", label: "RDS databases", word: "database", global: false,
        read: {
            args: ["rds", "describe-db-instances", ...MAX_ITEMS],
            list: ["DBInstances"],
            only: filter("db-instance-id"),
            item: (db) => ({
                id: text(db["DBInstanceIdentifier"]), name: text(db["DBInstanceIdentifier"]),
                state: text(db["DBInstanceStatus"]),
                detail: detail(`${text(db["Engine"])} ${text(db["EngineVersion"])}`.trim(),
                    text(db["DBInstanceClass"]), text(record(db["Endpoint"])["Address"])),
            }),
        },
    },
    {
        // rds/describe-db-clusters: `DBClusters[]` with `DBClusterIdentifier`, `Status`,
        // `Engine`, `EngineVersion`, `Endpoint` (a string here, not a structure).
        id: "rds-clusters", label: "RDS clusters", word: "cluster", global: false,
        read: {
            args: ["rds", "describe-db-clusters", ...MAX_ITEMS],
            list: ["DBClusters"],
            only: filter("db-cluster-id"),
            item: (cluster) => ({
                id: text(cluster["DBClusterIdentifier"]),
                name: text(cluster["DBClusterIdentifier"]),
                state: text(cluster["Status"]),
                detail: detail(`${text(cluster["Engine"])} ${text(cluster["EngineVersion"])}`
                    .trim(), text(cluster["Endpoint"])),
            }),
        },
    },
    { id: "ecs", label: "ECS services", word: "service", global: false, read: ecs_services },
    {
        // lambda/list-functions: `Functions[]` with `FunctionName`, `Runtime`,
        // `LastModified` (a string in ISO 8601).
        id: "lambda", label: "Lambda functions", word: "function", global: false,
        read: {
            args: ["lambda", "list-functions", ...MAX_ITEMS],
            list: ["Functions"],
            item: (lambda) => ({
                id: text(lambda["FunctionName"]), name: text(lambda["FunctionName"]), state: "",
                detail: detail(text(lambda["Runtime"]),
                    day(lambda["LastModified"]) === "" ? ""
                        : `changed ${day(lambda["LastModified"])}`),
            }),
        },
    },
    {
        // lightsail/get-instances: `instances[]` with `name`, `state.name`, `bundleId`,
        // `blueprintId`; `nextPageToken`.
        id: "lightsail-instances", label: "Lightsail instances", word: "server", global: false,
        read: {
            args: ["lightsail", "get-instances", ...MAX_ITEMS],
            list: ["instances"],
            item: (instance) => ({
                id: text(instance["name"]), name: text(instance["name"]),
                state: text(record(instance["state"])["name"]),
                detail: detail(text(instance["bundleId"]), text(instance["blueprintId"])),
            }),
        },
    },
    {
        // lightsail/get-relational-databases: `relationalDatabases[]` with `name`, `state`
        // (a string), `relationalDatabaseBundleId`, `relationalDatabaseBlueprintId`.
        id: "lightsail-databases", label: "Lightsail databases", word: "database", global: false,
        read: {
            args: ["lightsail", "get-relational-databases", ...MAX_ITEMS],
            list: ["relationalDatabases"],
            item: (db) => ({
                id: text(db["name"]), name: text(db["name"]), state: text(db["state"]),
                detail: detail(text(db["relationalDatabaseBundleId"]),
                    text(db["relationalDatabaseBlueprintId"])),
            }),
        },
    },
    {
        // elasticbeanstalk/describe-environments: `Environments[]` with `EnvironmentName`,
        // `Status` (`Ready`, `Launching`, `Updating`, …), `Health` (`Green`, `Yellow`,
        // `Red`, `Grey`), `CNAME`.
        id: "elasticbeanstalk", label: "Elastic Beanstalk environments", word: "environment",
        global: false,
        read: {
            args: ["elasticbeanstalk", "describe-environments", ...MAX_ITEMS],
            list: ["Environments"],
            only: (names) => ["--environment-names", ...names],
            item: (environment) => ({
                id: text(environment["EnvironmentName"]),
                name: text(environment["EnvironmentName"]),
                state: text(environment["Status"]),
                detail: detail(text(environment["Health"]) === "" ? ""
                    : `health ${text(environment["Health"]).toLowerCase()}`,
                text(environment["CNAME"])),
            }),
        },
    },
    {
        // apprunner/list-services: `ServiceSummaryList[]` with `ServiceName`, `ServiceArn`,
        // `ServiceUrl`, `Status`; `NextToken`. It has `--max-results`, not `--max-items`.
        id: "apprunner", label: "App Runner services", word: "service", global: false,
        read: {
            args: ["apprunner", "list-services", "--max-results", String(APPRUNNER_RESULTS_MAX)],
            list: ["ServiceSummaryList"],
            item: (service) => ({
                id: text(service["ServiceArn"]), name: text(service["ServiceName"]),
                state: text(service["Status"]), detail: text(service["ServiceUrl"]),
            }),
        },
    },
    {
        // amplify/list-apps: `apps[]` with `appId`, `name`, `defaultDomain`.
        id: "amplify", label: "Amplify apps", word: "app", global: false,
        read: {
            args: ["amplify", "list-apps", ...MAX_ITEMS],
            list: ["apps"],
            item: (app) => ({
                id: text(app["appId"]), name: text(app["name"]), state: "",
                detail: text(app["defaultDomain"]),
            }),
        },
    },
    {
        // s3api/list-buckets: `Buckets[]` with `Name`, `CreationDate`.
        id: "s3", label: "S3 buckets", word: "bucket", global: true,
        read: {
            args: ["s3api", "list-buckets", ...MAX_ITEMS],
            list: ["Buckets"],
            item: (bucket) => ({
                id: text(bucket["Name"]), name: text(bucket["Name"]), state: "",
                detail: day(bucket["CreationDate"]) === "" ? ""
                    : `made ${day(bucket["CreationDate"])}`,
            }),
        },
    },
    {
        // cloudfront/list-distributions: `DistributionList.Items[]` with `Id`,
        // `DomainName`, `Aliases.Items[]`, `Status`, `Enabled`. A distribution that is
        // switched off reads as `Disabled`, whatever its deployment's status.
        id: "cloudfront", label: "CloudFront distributions", word: "distribution", global: true,
        read: {
            args: ["cloudfront", "list-distributions", ...MAX_ITEMS],
            list: ["DistributionList", "Items"],
            item: (distribution) => ({
                id: text(distribution["Id"]), name: text(distribution["DomainName"]),
                state: distribution["Enabled"] === false ? "Disabled"
                    : text(distribution["Status"]),
                detail: entries(record(distribution["Aliases"])["Items"]).map(text).join(", "),
            }),
        },
    },
    {
        // route53/list-hosted-zones: `HostedZones[]` with `Id` (`/hostedzone/<id>`), `Name`,
        // `ResourceRecordSetCount`.
        id: "route53", label: "Route 53 hosted zones", word: "zone", global: true,
        read: {
            args: ["route53", "list-hosted-zones", ...MAX_ITEMS],
            list: ["HostedZones"],
            item: (zone) => ({
                id: last_part(text(zone["Id"])), name: text(zone["Name"]), state: "",
                detail: `${count(zone["ResourceRecordSetCount"])} records`,
            }),
        },
    },
];
