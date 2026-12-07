// The services view: one row per service with its state and its last usage sample (cpu,
// memory, i/o, process), under a line with the machine totals and this session's share. The
// cells read the latest sample (the `usage` event) on every render, so it updates them in
// place without a `session.updated`.
import type { ServiceStatus, ServiceUsage, ServiceView, SessionView } from "@spinner/protocol";

import { otherAddressTitle } from "./address.ts";
import { commandBrief } from "./command-text.ts";
import { MachineMark } from "./MachineMark.tsx";
import { ShortName } from "./ShortName.tsx";
import { stackOwnerLine } from "./stack-owner.ts";
import { StateMark, wordMark } from "./StateMark.tsx";

import {
    formatPercent,
    ioCell,
    memoryCell,
    processCell,
    serviceUsageOf,
    shareLine,
    stackUsageOf,
    type UsageSample,
} from "./usage.ts";

function UsageCells({ usage }: { usage: ServiceUsage | null | undefined }) {
    if (usage === null || usage === undefined) {
        return (
            <>
                <td className="svc-empty">—</td>
                <td className="svc-empty">—</td>
                <td className="svc-empty">—</td>
                <td className="svc-empty">—</td>
            </>
        );
    }
    return (
        <>
            <td>{formatPercent(usage.cpu_pct)}</td>
            <td>{memoryCell(usage)}</td>
            <td className="svc-quiet">{ioCell(usage)}</td>
            <td className="svc-quiet">{processCell(usage)}</td>
        </>
    );
}

export function ServiceTable({ view, usage }: {
    view: SessionView;
    usage: UsageSample | null;
}) {
    const { services } = view.stack;
    if (services.length === 0) {
        return <p className="ui-empty">Nothing spun up: this session has no stack.</p>;
    }
    const stack = stackUsageOf(view, usage);
    const starting = view.stack.state === "starting";
    const setupLine = setupQuietLine(view);
    const ownerLine = stackOwnerLine(view);
    return (
        <>
            <ShortName view={view} />
            {ownerLine !== null && (
                <p className="usage-share" aria-label="Stack spec">{ownerLine}</p>
            )}
            {starting && (
                <p className="usage-share">
                    <MachineMark kind="stack-starting" motion="run" />
                    {stackStartLine(view)}
                </p>
            )}
            {setupLine !== null && (
                <p className="usage-share">
                    <MachineMark kind="gear" />
                    {setupLine}
                </p>
            )}
            {usage !== null && stack !== null && (
                <p className="usage-share" aria-label="Usage">
                    {view.stack.state === "up" && <MachineMark kind="stack-up" />}
                    {shareLine(usage.machine, stack)}
                </p>
            )}
            <table className="ui-table services" aria-label="Services">
                <thead>
                    <tr>
                        <th>service</th>
                        <th>state</th>
                        <th>cpu</th>
                        <th>memory</th>
                        <th>i/o</th>
                        <th>process</th>
                    </tr>
                </thead>
                <tbody>
                    {services.map((service) => (
                        <tr key={service.name}>
                            <td>
                                {service.name}
                                {service.url !== null && (
                                    <span
                                        className="service-url"
                                        title={otherAddressTitle(service.other_hosts)}
                                    >
                                        {" "}{service.url}
                                    </span>
                                )}
                            </td>
                            <td>
                                <ServiceState service={service} starting={starting} />
                            </td>
                            <UsageCells usage={serviceUsageOf(view, service, usage)} />
                        </tr>
                    ))}
                </tbody>
            </table>
        </>
    );
}

function ServiceState({ service, starting }: { service: ServiceView; starting: boolean }) {
    const shown = shownStatus(service.status, starting);
    return (
        <>
            <StateMark state={wordMark(shown)} title={shown} /> {shown}
        </>
    );
}

function shownStatus(status: ServiceStatus, starting: boolean): string {
    if (!starting) {
        return status;
    }
    if (status === "stopped") {
        return "waiting";
    }
    if (status === "unhealthy") {
        return "failed";
    }
    return status;
}

/** `Starting the stack: 2 of 5 services up · 40 s` while an up is in progress. */
export function stackStartLine(view: SessionView, now: Date = new Date()): string {
    const services = view.stack.services;
    const up = services.filter(
        (service) => service.status === "healthy" || service.status === "unknown",
    ).length;
    const elapsed = elapsedText(view.summary.session.stack.started, now);
    const time = elapsed === null ? "" : ` · ${elapsed}`;
    return `Starting the stack: ${up} of ${services.length} services up${time}`;
}

/** One quiet line while installs still run. Null when setup is done or failed. */
export function setupQuietLine(view: SessionView, now: Date = new Date()): string | null {
    const setup = view.setup ?? view.summary.session.setup;
    if (setup?.state !== "running") {
        return null;
    }
    const step = setup.steps.find((item) => item.state === "running")
        ?? setup.steps.find((item) => item.state === "waiting");
    if (step === undefined) {
        return "Setup still runs.";
    }
    const command = step.command === undefined ? "" : ` · ${commandBrief(step.command)}`;
    const elapsed = elapsedAfterMinute(step.started, now);
    const time = elapsed === null ? "" : ` · ${elapsed}`;
    return `Setup still runs: ${step.repo}${command}${time}`;
}

function elapsedText(iso: string | undefined, now: Date): string | null {
    if (iso === undefined) {
        return null;
    }
    const ms = now.getTime() - Date.parse(iso);
    if (!Number.isFinite(ms) || ms < 0) {
        return null;
    }
    if (ms < 60_000) {
        return `${Math.max(1, Math.round(ms / 1000))} s`;
    }
    return `${Math.floor(ms / 60_000)} min`;
}

function elapsedAfterMinute(iso: string | undefined, now: Date): string | null {
    if (iso === undefined) {
        return null;
    }
    const ms = now.getTime() - Date.parse(iso);
    if (!Number.isFinite(ms) || ms < 60_000) {
        return null;
    }
    return `${Math.floor(ms / 60_000)} min`;
}
