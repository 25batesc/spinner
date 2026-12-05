// The Skills page's calls to the daemon (docs/DAEMON_API.md "Skills"). A refusal is thrown
// as the daemon's own sentence, which the page shows as it is.
import type {
    Job, JobResponse, PiPackagesResponse, SkillDetailResponse, SkillRemoveResponse,
    SkillReviewResponse, SkillsChangedResponse, SkillSourcesResponse, SkillsResponse,
    SourceSkillsResponse,
} from "@spinner/protocol";

import { postFailure } from "./events-client.ts";
import { untilAnswered } from "./session-writes.ts";

async function call<T>(
    method: "GET" | "POST" | "DELETE", path: string, body?: unknown, signal?: AbortSignal,
): Promise<T> {
    const request = fetch(path, {
        method,
        ...(signal === undefined ? {} : { signal }),
        ...(method === "GET" ? {} : {
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body ?? {}),
        }),
    });
    const response = await (method === "GET" ? request : untilAnswered(request));
    if (!response.ok) {
        throw new Error(postFailure(path, response.status, await response.text()));
    }
    return (await response.json()) as T;
}

const id = encodeURIComponent;

export function fetchSkills(signal?: AbortSignal): Promise<SkillsResponse> {
    return call("GET", "/skills", undefined, signal);
}

export function fetchSkill(skill: string, signal?: AbortSignal): Promise<SkillDetailResponse> {
    return call("GET", `/skills/installed/${id(skill)}`, undefined, signal);
}

export function switchSkill(skill: string, on: boolean): Promise<SkillsChangedResponse> {
    return call("POST", `/skills/installed/${id(skill)}/switch`, { on });
}

export function removeSkill(skill: string): Promise<SkillRemoveResponse> {
    return call("POST", `/skills/installed/${id(skill)}/remove`);
}

export async function revealSkill(skill: string): Promise<void> {
    await call("POST", `/skills/installed/${id(skill)}/reveal`);
}

export function fetchSources(signal?: AbortSignal): Promise<SkillSourcesResponse> {
    return call("GET", "/skills/sources", undefined, signal);
}

export function addSource(url: string): Promise<SkillSourcesResponse> {
    return call("POST", "/skills/sources", { url });
}

export function deleteSource(source: string): Promise<SkillSourcesResponse> {
    return call("DELETE", `/skills/sources/${id(source)}`);
}

export async function refreshSource(source: string): Promise<Job> {
    return (await call<JobResponse>("POST", `/skills/sources/${id(source)}/refresh`)).job;
}

export function fetchSourceSkills(
    source: string, signal?: AbortSignal,
): Promise<SourceSkillsResponse> {
    return call("GET", `/skills/sources/${id(source)}/skills`, undefined, signal);
}

export function fetchReview(
    source: string, path: string, signal?: AbortSignal,
): Promise<SkillReviewResponse> {
    return call("GET", `/skills/sources/${id(source)}/review?path=${id(path)}`, undefined, signal);
}

/** `read` is true: the page calls this only from the button that says he read the files. */
export function addSkill(
    source: string, path: string, commit: string,
): Promise<SkillsChangedResponse> {
    return call("POST", `/skills/sources/${id(source)}/add`, { path, commit, read: true });
}

export function fetchPackages(signal?: AbortSignal): Promise<PiPackagesResponse> {
    return call("GET", "/skills/packages", undefined, signal);
}

/** `understood` is true: the page calls this only after he ticked the sentence about code. */
export async function installPackage(source: string): Promise<Job> {
    const body = { source, understood: true };
    return (await call<JobResponse>("POST", "/skills/packages/install", body)).job;
}

export async function removePackage(source: string): Promise<Job> {
    return (await call<JobResponse>("POST", "/skills/packages/remove", { source })).job;
}
