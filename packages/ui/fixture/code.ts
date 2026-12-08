// The session's code of the fixture daemon, for the Library's `Code` root
// (`SessionCode.tsx`). Every repo of every session is the same small server in memory, in
// four layers: `src/presentation`, `src/application`, `src/domain` and `src/infrastructure`.
// One file is changed against the base and one is new; a `.env` is there and must never
// show. The routes answer as the daemon's do: one directory of the tree, a file as its
// source, the changed list, which strings name a place, and `Open in VS Code`, which starts
// nothing here. One session has a comment on lines of the code.
import type { ServerResponse } from "node:http";

import {
    code_path_hidden,
    parse_code_ref,
    type CodeChangedFile,
    type CodeEntry,
    type CodeResolved,
    type Comment,
} from "@spinner/protocol";

import {
    WEBSHOP_ARCHITECTURE_MD,
    WEBSHOP_DIAGRAMS_MD,
    WEBSHOP_ONBOARDING_MD,
    WEBSHOP_RUNBOOK_HTML,
} from "./library.ts";

export const CODE_ROUTE = /^\/sessions\/([^/]+)\/code(?:\/([^/]+))?(?:\/(tree|file|changed))?$/;

/** The session whose first comment is on lines of its code. */
export const CODE_COMMENT_DIR = "s17-refund-flow";
const COMMIT = "0a1b2c3d4e5f60718293a4b5c6d7e8f901234567";

const TILE = [
    "// A tile of the world: the smallest place a unit can stand on.",
    "import type { Unit } from \"../unit.ts\";",
    "",
    "export type Terrain = \"grass\" | \"water\" | \"rock\";",
    "",
    "export interface Tile {",
    "    x: number;",
    "    y: number;",
    "    terrain: Terrain;",
    "    unit: Unit | null;",
    "}",
    "",
    "/** The cost of a step onto a tile; water cannot be entered. */",
    "export function stepCost(tile: Tile): number {",
    "    if (tile.terrain === \"water\") {",
    "        return Number.POSITIVE_INFINITY;",
    "    }",
    "    return tile.terrain === \"rock\" ? 3 : 1;",
    "}",
    "",
    "/**",
    " * True when a unit can stand on the tile: it is land,",
    " * and no other unit is there.",
    " */",
    "export function isFree(tile: Tile): boolean {",
    "    return tile.terrain !== \"water\" && tile.unit === null;",
    "}",
    "",
    "export const LONG = \"a line that is long enough to scroll sideways in a narrow pane, "
        + "so the numbers can be seen to stay where they are while it moves\";",
    "",
].join("\n");

const FILES: Readonly<Record<string, string>> = {
    ".env": "API_KEY=sk-fixture-not-a-real-key\n",
    ".gitignore": "node_modules/\ndist/\n.env\n",
    "README.md": "# arena\n\nA small server in four layers.\n",
    "package.json": "{\n    \"name\": \"arena\",\n    \"type\": \"module\"\n}\n",
    "docs/layers.md": "# Layers\n\n`src/domain` knows nothing of `src/infrastructure`.\n",
    "docs/architecture.md": WEBSHOP_ARCHITECTURE_MD,
    "docs/diagrams.md": WEBSHOP_DIAGRAMS_MD,
    "docs/runbook.html": WEBSHOP_RUNBOOK_HTML,
    "docs/guides/onboarding.md": WEBSHOP_ONBOARDING_MD,
    "src/presentation/http/routes.ts":
        "import { moveUnit } from \"../../application/move-unit.ts\";\n\n"
        + "export const routes = { \"POST /move\": moveUnit };\n",
    "src/application/move-unit.ts":
        "import { stepCost, type Tile } from \"../domain/world/tile.ts\";\n\n"
        + "export function moveUnit(to: Tile): number {\n    return stepCost(to);\n}\n",
    "src/domain/unit.ts": "export interface Unit {\n    id: string;\n    moves: number;\n}\n",
    "src/domain/world/map.ts":
        "import type { Tile } from \"./tile.ts\";\n\nexport type WorldMap = Tile[][];\n",
    "src/domain/world/tile.ts": TILE,
    "src/infrastructure/store.ts": "export const store = new Map<string, string>();\n",
};

const CHANGED: readonly CodeChangedFile[] = [
    { path: "src/domain/unit.ts", change: "added" },
    { path: "src/domain/world/legacy.ts", change: "deleted" },
    { path: "src/domain/world/tile.ts", change: "modified" },
];

/** Source of a fixture code file, so fixture code comments carry their real lines. */
export function codeFileText(path: string): string | undefined {
    return FILES[path];
}

function shown(): string[] {
    return Object.keys(FILES).filter((path) => code_path_hidden(path, []) === null);
}

/** The first comment of `CODE_COMMENT_DIR`: the agent suggested to resolve it. */
export function seededCodeComment(repo: string): Comment {
    return {
        id: "c1",
        agent: "lead",
        anchor: {
            kind: "code", repo, path: "src/domain/world/tile.ts", first: 14, last: 19,
            quote: TILE.split("\n").slice(13, 19).join("\n"), commit: COMMIT, dirty: true,
        },
        messages: [
            {
                author: "operator", text: "Rock should cost 2, as the design says.",
                created: "2026-12-07T10:00:00.000Z",
            },
            {
                author: "lead", text: "The design says 3 in section 2; which one holds?",
                created: "2026-12-07T10:02:00.000Z",
            },
        ],
        state: "open",
        waiting_on: "operator",
        created: "2026-12-07T10:00:00.000Z",
        updated: "2026-12-07T10:02:00.000Z",
    };
}

function sendJson(response: ServerResponse, body: unknown, status = 200): true {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
    return true;
}

export class CodeFixture {
    /** `repos` answers the keys of a session's repos that have a worktree. */
    constructor(private readonly repos: (dir: string) => string[]) {}

    /** Answers a code route; false when `path` is not one. */
    handle(
        method: string, path: string, search: string, body: Record<string, unknown>,
        response: ServerResponse,
    ): boolean {
        const match = CODE_ROUTE.exec(path);
        if (match === null) {
            return false;
        }
        const [, dir = "", repo, route] = match;
        const repos = this.repos(dir);
        if (method === "GET" && repo === undefined) {
            const listed = repos.map((key) => ({ key, worktree: `worktrees/${key}` }));
            return sendJson(response, { repos: listed, vscode: true });
        }
        if (method === "POST" && repo === "resolve") {
            const candidates = Array.isArray(body["candidates"]) ? body["candidates"] : [];
            return sendJson(response, { found: this.resolve(repos, candidates.map(String)) });
        }
        if (method === "POST" && repo === "open") {
            return sendJson(response, { ok: true });
        }
        if (repo === undefined || !repos.includes(repo)) {
            return sendJson(response, { error: `${dir} has no worktree of a repo ${repo}` }, 404);
        }
        const asked = new URLSearchParams(search).get("path") ?? "";
        if (route === "changed") {
            return sendJson(response, { repo, base: COMMIT, files: CHANGED, truncated: false });
        }
        const hidden = code_path_hidden(asked, []);
        if (hidden !== null) {
            return sendJson(response, { error: `${asked} is not shown: ${hidden}` }, 403);
        }
        return route === "tree"
            ? this.tree(repo, asked, response)
            : this.file(dir, repo, asked, response);
    }

    private tree(repo: string, dir: string, response: ServerResponse): boolean {
        const prefix = dir === "" ? "" : `${dir}/`;
        const entries = new Map<string, CodeEntry>();
        for (const path of shown()) {
            if (!path.startsWith(prefix)) {
                continue;
            }
            const rest = path.slice(prefix.length);
            const slash = rest.indexOf("/");
            const name = slash < 0 ? rest : rest.slice(0, slash);
            const bytes = slash < 0 ? Buffer.byteLength(FILES[path] ?? "") : 0;
            const kind = slash < 0 ? "file" : "dir";
            entries.set(name, { name, path: `${prefix}${name}`, kind, bytes });
        }
        if (entries.size === 0) {
            return sendJson(response, { error: `no file ${dir} in ${repo}` }, 404);
        }
        const sorted = [...entries.values()].sort((a, b) =>
            a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "dir" ? -1 : 1);
        return sendJson(response, { repo, path: dir, entries: sorted, more: 0 });
    }

    private file(dir: string, repo: string, path: string, response: ServerResponse): boolean {
        const text = FILES[path];
        if (text === undefined) {
            return sendJson(response, { error: `no file ${path} in ${repo}` }, 404);
        }
        return sendJson(response, {
            repo, path, kind: "text", text, cut: false, commit: COMMIT,
            absolute: `/home/fixture/.spinner/sessions/${dir}/worktrees/${repo}/${path}`,
            bytes: Buffer.byteLength(text),
            dirty: CHANGED.some((file) => file.path === path),
        });
    }

    private resolve(repos: readonly string[], candidates: readonly string[]): CodeResolved[] {
        const files = shown();
        const found: CodeResolved[] = [];
        for (const candidate of candidates) {
            const ref = parse_code_ref(candidate);
            const repo = ref === null ? undefined : repos.find((key) => (ref.repo ?? key) === key);
            if (ref === null || repo === undefined) {
                continue;
            }
            const file = files.includes(ref.path);
            if (file || ref.path === "" || files.some((path) => path.startsWith(`${ref.path}/`))) {
                found.push({
                    candidate, repo, path: ref.path, kind: file ? "file" : "dir",
                    first: file ? ref.first : null, last: file ? ref.last : null,
                });
            }
        }
        return found;
    }
}
