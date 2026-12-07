// The part of the stand-in `aws` (`fake-aws.ts`) that answers the reads of the live view.
// It calls nothing. The scenario file says which account the profile sees (`full`, `every`
// or `empty`), which cloud stacks exist with their resources, which commands are refused,
// which fail with a message of their own, and which hang. Each answer has the fields the
// AWS CLI command reference (version 2.43.3, read on 2026-12-07) shows in the "Output"
// section of the command's page, and a few more of that page which the plugin must not
// show: an instance's other tags, a database's master user and the ARN of its secret. The
// error texts are written after the CLI's as remembered, not recorded from one. Names are
// neutral: the shop of `example.com`, in the account of the profile that asks. A command
// that is asked for ids (`--filters Name=instance-id,Values=…`, `db-instance-id`,
// `db-cluster-id`, `--environment-names`) answers the things with those ids that exist,
// and no error for one that is gone: as remembered of AWS, not read in the reference.
//   cloudformation describe-stacks [--stack-name], list-stack-resources --stack-name
//   ec2 describe-instances          rds describe-db-instances, describe-db-clusters
//   ecs list-clusters, list-services, describe-services
//   lambda list-functions           lightsail get-instances, get-relational-databases
//   elasticbeanstalk describe-environments          apprunner list-services
//   amplify list-apps               s3api list-buckets
//   cloudfront list-distributions   route53 list-hosted-zones

/** One resource of a cloud stack the scenario names. */
export interface LiveResource {
    logical: string;
    type: string;
    physical: string;
    status: string;
}

/** What a test or the proof says of the account, under `live` of the scenario file. */
export interface LiveScenario {
    /**
     * `full`: two instances, a database, a cluster with two services, functions, buckets,
     * a distribution with aliases, a hosted zone, a cloud stack made outside Spinner.
     * `every`: `full`, and one of each other kind. `empty`, also when absent: nothing.
     */
    account?: "full" | "every" | "empty";
    /**
     * The cloud stacks that exist beside the account's own, by name. `changed` is the
     * time of the stack's last update; a stack without it was never updated.
     */
    stacks?: Record<string, { status: string; changed?: string; resources: LiveResource[] }>;
    /** The state of an instance, a database or a distribution, by its id, in AWS's word. */
    states?: Record<string, string>;
    /** Ids of things of the account that are gone from it. */
    gone?: string[];
    /** Commands, as `ec2 describe-instances`, that AWS refuses for the profile. */
    denied?: string[];
    /** Commands that fail, with the message. */
    fails?: Record<string, string>;
    /** Commands that do not answer: they wait `HANG_MS`, longer than the plugin does. */
    hangs?: string[];
    /** Every command waits this long before it answers; at once when absent. */
    delay_ms?: number;
}

/** How long a command that hangs waits: bounded, so that a lost stand-in ends by itself. */
const HANG_MS = 30_000;
const DELAY_MS_MAX = 5_000;

export interface LiveCall {
    service: string;
    operation: string;
    account: string;
    region: string;
    scenario: LiveScenario;
    option(name: string): string | undefined;
    /** The values after an option, up to the next option: `--services a b`. */
    values(name: string): string[];
    fail(code: number, message: string): never;
}

/** The names of the API operations, for the error texts. */
const API_NAMES: Record<string, string> = {
    "cloudformation describe-stacks": "DescribeStacks",
    "cloudformation list-stack-resources": "ListStackResources",
    "ec2 describe-instances": "DescribeInstances",
    "rds describe-db-instances": "DescribeDBInstances",
    "rds describe-db-clusters": "DescribeDBClusters",
    "ecs list-clusters": "ListClusters",
    "ecs list-services": "ListServices",
    "ecs describe-services": "DescribeServices",
    "lambda list-functions": "ListFunctions",
    "lightsail get-instances": "GetInstances",
    "lightsail get-relational-databases": "GetRelationalDatabases",
    "elasticbeanstalk describe-environments": "DescribeEnvironments",
    "apprunner list-services": "ListServices",
    "amplify list-apps": "ListApps",
    "s3api list-buckets": "ListBuckets",
    "cloudfront list-distributions": "ListDistributions",
    "route53 list-hosted-zones": "ListHostedZones",
};

/**
 * How long the stand-in waits before it answers a command: `HANG_MS` for one that hangs,
 * the scenario's delay for another read of the live view, nothing for any other command.
 * The stand-in waits without blocking, so that it ends at once when the plugin stops it.
 */
export function live_wait_ms(scenario: LiveScenario, command: string): number {
    if (API_NAMES[command] === undefined) {
        return 0;
    }
    return scenario.hangs?.includes(command) === true ? HANG_MS
        : Math.min(scenario.delay_ms ?? 0, DELAY_MS_MAX);
}

/** The first `--max-items` entries, and the token the CLI adds when it left some out. */
function page<T>(call: LiveCall, key: string, all: T[]): Record<string, T[] | string> {
    const stated = call.option("--max-items") ?? call.option("--max-results") ?? "";
    const max = Number.parseInt(stated, 10);
    if (!Number.isFinite(max) || all.length <= max) {
        return { [key]: all };
    }
    return { [key]: all.slice(0, max), NextToken: "stand-in-next-token" };
}

/**
 * The ids a command was asked for with `--filters Name=<name>,Values=<a>,<b>`; null for a
 * command that was asked for the whole list.
 */
function asked_ids(call: LiveCall, name: string): string[] | null {
    const stated = call.option("--filters") ?? "";
    const lead = `Name=${name},Values=`;
    return stated.startsWith(lead) ? stated.slice(lead.length).split(",") : null;
}

/** The entries that are still in the account and, for a call that names ids, among them. */
function present<T>(
    scenario: LiveScenario,
    ids: string[] | null,
    all: T[],
    id_of: (entry: T) => string,
): T[] {
    return all.filter((entry) => scenario.gone?.includes(id_of(entry)) !== true &&
        (ids === null || ids.includes(id_of(entry))));
}

/** The resources of the scenario's cloud stacks that have the type, by their physical ids. */
function of_type(scenario: LiveScenario, type: string): string[] {
    return Object.values(scenario.stacks ?? {}).flatMap((stack) =>
        stack.resources.filter((resource) => resource.type === type)
            .map((resource) => resource.physical));
}

function db_instance(
    id: string,
    region: string,
    account: string,
    state: string,
): Record<string, unknown> {
    return {
        DBInstanceIdentifier: id, DBInstanceClass: "db.t4g.micro", Engine: "postgres",
        EngineVersion: "16.4", DBInstanceStatus: state, MasterUsername: "shopadmin",
        Endpoint: { Address: `${id}.c1example.${region}.rds.amazonaws.com`, Port: 5432 },
        MasterUserSecret: {
            SecretArn: `arn:aws:secretsmanager:${region}:${account}:secret:rds!db-stand-in`,
            SecretStatus: "active",
        },
        TagList: [{ Key: "owner", Value: "tag-value-never-shown" }],
    };
}

/**
 * Answers one read of the live view: what it prints on standard output. Null for a
 * command that is not one of them, and for `describe-stacks` of a stack the scenario does
 * not name, which the stand-in's CloudFormation answers from its own file.
 */
export function live(call: LiveCall): string | null {
    const { service, operation, scenario, account, region } = call;
    const command = `${service} ${operation}`;
    const api = API_NAMES[command];
    if (api === undefined) {
        return null;
    }
    const stack_name = call.option("--stack-name");
    const stacks = scenario.stacks ?? {};
    if (command === "cloudformation describe-stacks" && stack_name !== undefined &&
        stacks[stack_name] === undefined) {
        return null;
    }
    if (scenario.denied?.includes(command) === true) {
        return call.fail(254, service === "ec2"
            ? `An error occurred (UnauthorizedOperation) when calling the ${api} operation: ` +
                "You are not authorized to perform this operation."
            : `An error occurred (AccessDenied) when calling the ${api} operation: User: ` +
                `arn:aws:iam::${account}:user/sam is not authorized to perform this action`);
    }
    const failure = scenario.fails?.[command];
    if (failure !== undefined) {
        return call.fail(254, failure);
    }
    const full = scenario.account === "full" || scenario.account === "every";
    const every = scenario.account === "every";
    const print = (answer: Record<string, unknown>): string => JSON.stringify(answer, null, 4);
    const arn = (kind: string, rest: string): string =>
        `arn:aws:${kind}:${region}:${account}:${rest}`;
    switch (command) {
        case "cloudformation describe-stacks": {
            const own = Object.entries(stacks).map(([StackName, stack]) => ({
                StackName, StackStatus: stack.status, CreationTime: "2026-11-02T09:00:00Z",
                ...(stack.changed === undefined ? {} : { LastUpdatedTime: stack.changed }),
            }));
            if (stack_name !== undefined) {
                return print({ Stacks: own.filter((stack) => stack.StackName === stack_name) });
            }
            const outside = full ? [{
                StackName: "legacy-network", StackStatus: "UPDATE_ROLLBACK_COMPLETE",
                CreationTime: "2024-05-01T12:00:00Z",
            }] : [];
            return print(page(call, "Stacks", [...own, ...outside]));
        }
        case "cloudformation list-stack-resources": {
            const stack = stacks[stack_name ?? ""];
            if (stack === undefined) {
                return call.fail(254, `An error occurred (ValidationError) when calling the ` +
                    `${api} operation: Stack with id ${stack_name} does not exist`);
            }
            return print(page(call, "StackResourceSummaries", stack.resources.map((resource) => ({
                LogicalResourceId: resource.logical, PhysicalResourceId: resource.physical,
                ResourceType: resource.type, ResourceStatus: resource.status,
                LastUpdatedTimestamp: "2026-11-02T09:10:00Z",
            }))));
        }
        case "ec2 describe-instances": {
            const tags = (name: string): Record<string, string>[] => [
                { Key: "Name", Value: name }, { Key: "owner", Value: "tag-value-never-shown" },
            ];
            const instances = full ? [
                {
                    InstanceId: "i-0a1b2c3d4e5f60001", InstanceType: "t3.small",
                    State: {
                        Code: 16, Name: scenario.states?.["i-0a1b2c3d4e5f60001"] ?? "running",
                    },
                    PublicIpAddress: "203.0.113.10",
                    PublicDnsName: "ec2-203-0-113-10.compute-1.amazonaws.com",
                    Tags: tags("web-1"),
                },
                {
                    InstanceId: "i-0a1b2c3d4e5f60002", InstanceType: "t3.micro",
                    State: { Code: 80, Name: "stopped" }, PublicDnsName: "",
                    Tags: tags("worker-1"),
                },
            ] : [];
            // One reservation per instance, as instances launched one at a time have.
            const asked = asked_ids(call, "instance-id");
            const all = present(scenario, asked, instances, (instance) => instance.InstanceId)
                .map((instance) => (
                    { ReservationId: `r-${instance.InstanceId.slice(2)}`, Instances: [instance] }
                ));
            return print(page(call, "Reservations", all));
        }
        case "rds describe-db-instances": {
            const ids = [...(full ? ["shop-db"] : []),
                ...of_type(scenario, "AWS::RDS::DBInstance")];
            const asked = asked_ids(call, "db-instance-id");
            return print(page(call, "DBInstances", present(scenario, asked, ids, (id) => id)
                .map((id) => db_instance(
                    id, region, account, scenario.states?.[id] ?? "available",
                ))));
        }
        case "rds describe-db-clusters": {
            const clusters = every ? [{
                DBClusterIdentifier: "shop-aurora", Status: "available",
                Engine: "aurora-postgresql", EngineVersion: "16.4", MasterUsername: "shopadmin",
                Endpoint: `shop-aurora.cluster-c1example.${region}.rds.amazonaws.com`,
            }] : [];
            const asked = asked_ids(call, "db-cluster-id");
            return print(page(call, "DBClusters", present(scenario, asked, clusters,
                (cluster) => cluster.DBClusterIdentifier)));
        }
        case "ecs list-clusters":
            return print(page(call, "clusterArns", full ? [arn("ecs", "cluster/shop")] : []));
        case "ecs list-services":
            return print(page(call, "serviceArns", full
                ? [arn("ecs", "service/shop/api"), arn("ecs", "service/shop/jobs")] : []));
        case "ecs describe-services":
            return print({
                services: call.values("--services").map((service) => ({
                    serviceArn: service, serviceName: service.split("/").at(-1),
                    clusterArn: call.option("--cluster"), status: "ACTIVE",
                    desiredCount: service.endsWith("/api") ? 2 : 1,
                    runningCount: service.endsWith("/api") ? 2 : 0,
                })),
                failures: [],
            });
        case "lambda list-functions":
            return print(page(call, "Functions", full ? [
                {
                    FunctionName: "resize-images", Runtime: "python3.12",
                    LastModified: "2026-11-20T10:15:00.000+0000",
                    Environment: { Variables: { API_TOKEN: "stand-in-variable-never-shown" } },
                },
                {
                    FunctionName: "nightly-report", Runtime: "nodejs22.x",
                    LastModified: "2026-10-03T08:00:00.000+0000",
                },
            ] : []));
        case "lightsail get-instances":
            return print({ instances: every ? [{
                name: "blog", state: { code: 16, name: "running" }, bundleId: "nano_3_0",
                blueprintId: "wordpress", publicIpAddress: "203.0.113.20",
            }] : [] });
        case "lightsail get-relational-databases":
            return print({ relationalDatabases: every ? [{
                name: "blog-db", state: "available", relationalDatabaseBundleId: "micro_2_0",
                relationalDatabaseBlueprintId: "mysql_8_0", engine: "mysql",
                masterUsername: "dbmasteruser",
            }] : [] });
        case "elasticbeanstalk describe-environments": {
            const environments = every ? [{
                EnvironmentName: "shop-env", EnvironmentId: "e-abcdefghij", Status: "Ready",
                Health: "Green", CNAME: `shop-env.${region}.elasticbeanstalk.com`,
            }] : [];
            const names = call.values("--environment-names");
            return print(page(call, "Environments", present(scenario,
                names.length === 0 ? null : names, environments,
                (environment) => environment.EnvironmentName)));
        }
        case "apprunner list-services":
            return print(page(call, "ServiceSummaryList", every ? [{
                ServiceName: "shop-web", ServiceId: "0123456789abcdef", Status: "RUNNING",
                ServiceArn: arn("apprunner", "service/shop-web/0123456789abcdef"),
                ServiceUrl: `abc123def4.${region}.awsapprunner.com`,
            }] : []));
        case "amplify list-apps":
            return print(page(call, "apps", every ? [{
                appId: "d1a2b3c4d5e6f7", name: "shop-site", platform: "WEB",
                defaultDomain: "d1a2b3c4d5e6f7.amplifyapp.com",
                environmentVariables: { API_SECRET: "stand-in-variable-never-shown" },
            }] : []));
        case "s3api list-buckets": {
            const names = [...(full ? ["shop-assets", "shop-logs"] : []),
                ...of_type(scenario, "AWS::S3::Bucket")];
            return print({
                ...page(call, "Buckets", names.map((Name) => (
                    { Name, CreationDate: "2025-03-02T11:30:00+00:00" }
                ))),
                Owner: { ID: "stand-in-owner-id" },
            });
        }
        case "cloudfront list-distributions": {
            const items = present(scenario, null, full ? [{
                Id: "E1ABCDEF234567", DomainName: "d111111abcdef8.cloudfront.net",
                Aliases: { Quantity: 2, Items: ["www.example.com", "example.com"] },
                Status: scenario.states?.["E1ABCDEF234567"] ?? "Deployed", Enabled: true,
            }] : [], (item) => item.Id);
            // As remembered: the answer has no `Items` when the account has no distribution.
            const list = { Marker: "", MaxItems: 100, IsTruncated: false, Quantity: items.length };
            return print({
                DistributionList: items.length === 0 ? list : { ...list, Items: items },
            });
        }
        case "route53 list-hosted-zones":
            return print(page(call, "HostedZones", full ? [{
                Id: "/hostedzone/Z0123456789ABCDEFGHIJ", Name: "example.com.",
                ResourceRecordSetCount: 12, Config: { PrivateZone: false },
            }] : []));
        default:
            return null;
    }
}
