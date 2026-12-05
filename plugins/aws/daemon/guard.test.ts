// Goal: which shell commands of an agent the plugin's guard lets run. Method: a table of
// commands and verdicts through `check_command`, for an agent of a bound project and for
// one of a project that is not bound, and the trigger the pi extension tests first. The
// last group pins what the guard does not see, so that the README's list stays true.
import { describe, expect, it } from "vitest";
import { CHANGE_REFUSAL, UNBOUND_REFUSAL } from "../protocol/aws.js";
import { NOT_BOUND, type AgentAccess } from "./agent.js";
import { GUARD_TRIGGER, check_command, simple_commands } from "./guard.js";

const BOUND: AgentAccess = {
    bound: true, profile: "personal-read", account: "111122223333", region: "us-east-1",
};

function verdict(command: string, access: AgentAccess = BOUND): string | null {
    return check_command(command, access);
}

describe("an agent of a bound project", () => {
    it.each([
        "aws ec2 describe-instances",
        "aws s3api list-buckets --query 'Buckets[].Name'",
        "aws rds describe-db-instances --region eu-west-1 --output json",
        "aws cloudformation get-template --stack-name arena-db",
        "aws cloudtrail lookup-events --max-results 5",
        "aws logs filter-log-events --log-group-name /arena/api",
        "aws logs tail /arena/api --since 10m",
        "aws ec2 wait instance-running --instance-ids i-0abc",
        "aws sts get-caller-identity",
        "aws s3 ls s3://arena-assets/",
        "aws help",
        "aws rds help",
        "aws --version",
        "aws configure list",
        "aws configure list-profiles",
        "aws configure get region",
        "aws ssm get-parameter --name /arena/url",
        "aws ec2 describe-instances --profile personal-read",
        "aws --profile=personal-read s3 ls",
        "/opt/homebrew/bin/aws ec2 describe-vpcs",
        "cd infra && aws ec2 describe-vpcs | jq '.Vpcs[].VpcId'",
        "aws ec2 describe-instances > out.json 2>&1; cat out.json",
    ])("may run the read `%s`", (command) => {
        expect(verdict(command)).toBeNull();
    });

    it.each([
        "aws ec2 run-instances --image-id ami-1",
        "aws rds create-db-instance --db-instance-identifier arena",
        "aws rds delete-db-instance --db-instance-identifier arena",
        "aws s3 cp build/ s3://arena-assets/ --recursive",
        "aws s3 rm s3://arena-assets/a.txt",
        "aws cloudformation deploy --template-file t.yaml --stack-name arena",
        "aws iam create-access-key --user-name sam",
        "aws sts assume-role --role-arn arn:aws:iam::444455556666:role/admin",
        "aws lambda invoke --function-name arena out.json",
        "aws ec2 describe-instances && aws ec2 terminate-instances --instance-ids i-1",
        "aws ec2 describe-instances; aws ec2 stop-instances --instance-ids i-1",
        "echo start\naws dynamodb put-item --table-name arena --item '{}'",
        "echo $(aws s3 rb s3://arena-assets)",
        'echo "now: `aws s3 rb s3://arena-assets`"',
        'bash -c "aws s3 rb s3://arena-assets"',
        "sh -lc 'aws ec2 terminate-instances --instance-ids i-1'",
        "eval 'aws s3 rb s3://arena-assets'",
        "sudo aws ec2 reboot-instances --instance-ids i-1",
        "echo i-1 | xargs -n 1 aws ec2 terminate-instances --instance-ids",
        "timeout 30 aws s3 sync . s3://arena-assets",
        "(aws s3 mb s3://arena-new)",
        "{ aws s3 mb s3://arena-new; }",
        "'aws' s3 mb s3://arena-new",
    ])("is told where a change goes for `%s`", (command) => {
        expect(verdict(command)).toBe(CHANGE_REFUSAL);
    });

    it.each([
        ["aws configure", "aws configure"],
        ["aws configure set region eu-west-1", "aws configure set"],
        ["aws configure sso", "aws configure sso"],
        ["aws configure import --csv file://keys.csv", "aws configure import"],
        ["aws configure export-credentials --format env", "export-credentials"],
        ["aws configure get aws_secret_access_key", "it prints a secret"],
        ["aws sso login", "aws sso login"],
        ["aws sso logout", "aws sso logout"],
        ["aws secretsmanager get-secret-value --secret-id arena/db", "secret's value"],
        ["aws secretsmanager batch-get-secret-value --secret-id-list a", "secret's value"],
        ["aws ssm get-parameter --name /arena/db --with-decryption", "--with-decryption"],
        ["aws ssm get-parameters-by-path --path /arena --with-decryption", "--with-decryption"],
        ["aws ssm start-session --target i-0abc", "aws ssm start-session"],
        ["aws ecr get-login-password", "secret's value"],
        ["aws sts get-session-token", "secret's value"],
        ["aws s3 ls --profile work", "--profile work"],
        ["aws --profile=work ec2 describe-instances", "--profile work"],
        ["aws ec2 describe-instances --profile personal", "--profile personal"],
        ["AWS_PROFILE=work aws s3 ls", "AWS_PROFILE"],
        ["env AWS_PROFILE=work aws s3 ls", "AWS_PROFILE"],
        ["env -u AWS_PROFILE aws s3 ls", "AWS_PROFILE"],
        ["export AWS_PROFILE=work", "AWS_PROFILE"],
        ["export AWS_ACCESS_KEY_ID=AKIASTANDINSTANDIN00 && aws s3 ls", "AWS_ACCESS_KEY_ID"],
        ["unset AWS_PROFILE; aws s3 ls", "AWS_PROFILE"],
        ["AWS_CONFIG_FILE=~/.aws/config terraform plan", "AWS_CONFIG_FILE"],
        ["declare -x AWS_REGION=eu-west-1", "AWS_REGION"],
    ])("is refused by name for `%s`", (command, named) => {
        const refusal = verdict(command);
        expect(refusal).not.toBeNull();
        expect(refusal).not.toBe(CHANGE_REFUSAL);
        expect(refusal).toContain(named);
    });

    it.each([
        'echo "run aws s3 rm by hand"',
        "git commit -m 'aws: bind a profile; aws s3 rm is refused'",
        "grep -rn 'aws ec2 terminate-instances' docs/",
        "cat plugins/aws/README.md",
        "ls plugins/aws && which aws",
        "echo $AWS_PROFILE $AWS_REGION",
        "printenv AWS_PROFILE",
        "env | grep AWS_",
        "brew info awscli",
        "export PATH=$PATH:/opt/bin",
    ])("lets `%s` run: it only mentions AWS", (command) => {
        expect(verdict(command)).toBeNull();
    });
});

describe("an agent of a project that is not bound", () => {
    it.each([
        "aws ec2 describe-instances",
        "aws s3 ls",
        "aws sts get-caller-identity",
        "aws sso login",
        "aws s3 ls --profile work",
        "aws rds create-db-instance --db-instance-identifier arena",
    ])("is told the project is not bound for `%s`", (command) => {
        expect(verdict(command, NOT_BOUND)).toBe(UNBOUND_REFUSAL);
    });

    it("may still read the help, the version and the (empty) config", () => {
        for (const command of ["aws help", "aws --version", "aws configure list-profiles"]) {
            expect(verdict(command, NOT_BOUND)).toBeNull();
        }
    });

    it("may not point the CLI back at the operator's files", () => {
        expect(verdict("AWS_CONFIG_FILE=~/.aws/config aws s3 ls", NOT_BOUND))
            .toContain("AWS_CONFIG_FILE");
        expect(verdict("export AWS_PROFILE=work", NOT_BOUND)).toContain("AWS_PROFILE");
    });
});

describe("the trigger the extension tests each command with", () => {
    const trigger = new RegExp(GUARD_TRIGGER);

    it("matches a command that runs aws or names an AWS variable", () => {
        for (const command of [
            "aws s3 ls", "cd x && aws s3 ls", "/usr/local/bin/aws s3 ls", "$(aws s3 ls)",
            "export AWS_PROFILE=work", "echo $AWS_REGION", 'bash -c "aws s3 ls"',
        ]) {
            expect(trigger.test(command), command).toBe(true);
        }
    });

    it("does not match an ordinary command, so it pays no round trip", () => {
        for (const command of [
            "ls -la", "git status", "pnpm -r typecheck", "cat plugins/aws.md", "brew info awscli",
            "node tools/draws.js", "grep -rn laws docs/",
        ]) {
            expect(trigger.test(command), command).toBe(false);
        }
    });
});

describe("reading a command line", () => {
    it("splits at the shell's separators and takes the quotes off", () => {
        expect(simple_commands("a 'b c' \"d e\"; f && g | h")).toEqual([
            ["a", "b c", "d e"], ["f"], ["g"], ["h"],
        ]);
        expect(simple_commands('echo "x $(aws s3 ls) y"')).toEqual([
            ["echo", "x "], ["aws", "s3", "ls"], [" y"],
        ]);
    });
});

describe("the CloudFormation verbs that change", () => {
    it.each([
        "aws cloudformation create-change-set --stack-name arena-prod --change-set-name x",
        "aws cloudformation execute-change-set --change-set-name spinner-p-3",
        "aws cloudformation delete-change-set --change-set-name spinner-p-3",
        "aws cloudformation deploy --template-file infra/arena.yaml --stack-name arena-prod",
        "aws cloudformation create-stack --stack-name arena-prod --template-body file://x",
        "aws cloudformation update-stack --stack-name arena-prod --use-previous-template",
        "aws cloudformation delete-stack --stack-name arena-prod",
        "aws cloudformation set-stack-policy --stack-name arena-prod --stack-policy-body {}",
        "aws cloudformation update-termination-protection --stack-name arena-prod " +
            "--no-enable-termination-protection",
        "aws cloudformation continue-update-rollback --stack-name arena-prod",
        "aws cloudformation cancel-update-stack --stack-name arena-prod",
        "aws cloudformation package --template-file x --s3-bucket arena-assets",
    ])("is refused, and the sentence points to the tool: `%s`", (command) => {
        expect(verdict(command)).toBe(CHANGE_REFUSAL);
        expect(CHANGE_REFUSAL).toContain("`aws_plan`");
    });

    it.each([
        "aws cloudformation describe-stacks --stack-name arena-prod",
        "aws cloudformation describe-stack-events --stack-name arena-prod",
        "aws cloudformation describe-change-set --stack-name arena-prod --change-set-name x",
        "aws cloudformation list-change-sets --stack-name arena-prod",
        "aws cloudformation get-template --stack-name arena-prod",
        "aws cloudformation wait stack-update-complete --stack-name arena-prod",
    ])("lets a read pass: `%s`", (command) => {
        expect(verdict(command)).toBeNull();
    });

    it("refuses `validate-template`, which reads nothing of the account: the tool does it",
        () => {
            expect(verdict("aws cloudformation validate-template --template-body file://x"))
                .toBe(CHANGE_REFUSAL);
        });
});

describe("what the guard does not see (it is not a boundary)", () => {
    it.each([
        "./deploy.sh",
        "python3 -c 'import boto3; boto3.client(\"s3\").delete_bucket(Bucket=\"arena\")'",
        "a=aws; $a s3 rb s3://arena-assets",
        "$(echo aws) s3 rb s3://arena-assets",
        "python3 -m awscli s3 rb s3://arena-assets",
        "terraform apply -auto-approve",
    ])("lets `%s` pass", (command) => {
        expect(verdict(command)).toBeNull();
    });
});
