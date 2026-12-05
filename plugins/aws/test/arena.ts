// The project "arena" for the plugin's tests: a repo `server` with a remote, cloned where
// the project file says, and an infrastructure file on its base branch. Nothing here calls
// AWS; the stand-in `aws` reads the template the plugin hands it.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const TEMPLATE_PATH = "infra/arena.yaml";

/** A database, its security group and a bucket: small, and it passes the plan's rules. */
export const TEMPLATE = `Parameters:
  Environment: { Type: String }
Resources:
  DbGroup:
    Type: AWS::EC2::SecurityGroup
    Properties: { GroupDescription: arena database }
  Db:
    Type: AWS::RDS::DBInstance
    DeletionPolicy: Snapshot
    UpdateReplacePolicy: Snapshot
    Properties:
      Engine: postgres
      DBInstanceClass: db.t4g.micro
      AllocatedStorage: "20"
      ManageMasterUserPassword: true
      MasterUsername: arena
      DeletionProtection: true
      BackupRetentionPeriod: 7
      StorageEncrypted: true
      PubliclyAccessible: false
  Assets:
    Type: AWS::S3::Bucket
    DeletionPolicy: Retain
    UpdateReplacePolicy: Retain
Outputs:
  DbHost: { Value: !GetAtt Db.Endpoint.Address }
`;

export const BLOCK = `aws:
  region: us-east-1
  environments:
    staging: { protected: false }
    prod: { protected: true }
  template: { repo: server, path: ${TEMPLATE_PATH} }
  tags: { team: games }
`;

export interface Arena {
    /** The clone the project file names. */
    repo: string;
    /** The project's `spinner.yaml`. */
    spec: string;
    /** Writes the template in the clone and commits it on `main`; pushes unless told not to. */
    commit(text: string, push?: boolean): string;
}

function git(cwd: string, ...args: string[]): string {
    return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
}

/** Makes the remote, the clone with the template on `main`, and the project file in `home`. */
export function make_arena(root: string, home: string, block: string = BLOCK): Arena {
    const seed = join(root, "seed");
    execFileSync("git", ["init", "--quiet", "--initial-branch", "main", seed]);
    git(seed, "config", "user.email", "t@example.com");
    git(seed, "config", "user.name", "t");
    mkdirSync(dirname(join(seed, TEMPLATE_PATH)), { recursive: true });
    writeFileSync(join(seed, TEMPLATE_PATH), TEMPLATE);
    git(seed, "add", ".");
    git(seed, "commit", "--quiet", "-m", "the infrastructure file");
    const origin = join(root, "origin.git");
    execFileSync("git", ["clone", "--quiet", "--bare", seed, origin]);
    const repo = join(root, "code", "server");
    execFileSync("git", ["clone", "--quiet", origin, repo]);
    git(repo, "config", "user.email", "t@example.com");
    git(repo, "config", "user.name", "t");
    const dir = join(home, "projects", "arena");
    mkdirSync(dir, { recursive: true });
    const spec = join(dir, "spinner.yaml");
    writeFileSync(spec, `name: arena\nbase: main\nrepos:\n  server: { path: ${repo} }\n` +
        `services: {}\n${block}`);
    return {
        repo,
        spec,
        commit: (text, push = true) => {
            writeFileSync(join(repo, TEMPLATE_PATH), text);
            git(repo, "commit", "--quiet", "-am", "a change to the infrastructure file");
            if (push) {
                git(repo, "push", "--quiet", "origin", "main");
            }
            return git(repo, "rev-parse", "HEAD");
        },
    };
}
