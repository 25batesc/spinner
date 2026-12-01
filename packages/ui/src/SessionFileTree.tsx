// The folder tree of the Files view (`SessionFiles.tsx`). The library and the drawer both use
// it for working files and for Spinner's own files. The parent holds what is open.
import {
    ageLabel,
    dirOpen,
    sizeLabel,
    type FileNode,
} from "./session-files.ts";

/** What `shown` is while the body lists every comment of the session instead of a file. */
export const ALL_COMMENTS = "#comments";

interface TreeProps {
    nodes: FileNode[];
    depth: number;
    shown: string | null;
    /** Every directory shows open: a filter is on. */
    allOpen: boolean;
    toggled: Record<string, boolean>;
    /** The open comments on each file, by path. */
    counts: Record<string, number>;
    now: Date;
    /** A display name for a path, when the file's own name is the wrong word. */
    names?: Record<string, string> | undefined;
    onPick: (path: string) => void;
    onToggle: (path: string, open: boolean) => void;
}

/** One level of the tree. A closed directory renders none of its entries. */
export function Tree(props: TreeProps) {
    const { nodes, depth, shown, allOpen, toggled, counts, now, names, onPick, onToggle } = props;
    return (
        <ul className="sf-tree" role={depth === 0 ? "tree" : "group"}>
            {nodes.map((node) => {
                const dir = node.kind === "dir";
                const open = dir && (allOpen || dirOpen(node.path, toggled));
                const count = counts[node.path] ?? 0;
                const label = names?.[node.path] ?? node.name;
                return (
                    <li key={node.path} role="treeitem" aria-expanded={dir ? open : undefined}>
                        <button
                            type="button"
                            className="sf-row ui-row"
                            style={{ paddingLeft: `${8 + depth * 14}px` }}
                            data-path={node.path}
                            data-kind={node.kind}
                            aria-pressed={dir ? undefined : node.path === shown}
                            data-selected={!dir && node.path === shown ? "" : undefined}
                            title={dir
                                ? `${node.path}/ · ${node.files} files`
                                : `${node.path} · ${sizeLabel(node.bytes)}`}
                            onClick={() => (dir ? onToggle(node.path, !open) : onPick(node.path))}
                        >
                            <span className="sf-twist" aria-hidden="true">
                                {dir ? (open ? "▾" : "▸") : ""}
                            </span>
                            <span className="sf-name">{label}</span>
                            {count > 0 && <span className="ui-badge">{count}</span>}
                            <span className="sf-meta">
                                {dir ? node.files : ageLabel(node.mtime, now)}
                            </span>
                        </button>
                        {open && node.children.length > 0 && (
                            <Tree {...props} nodes={node.children} depth={depth + 1} />
                        )}
                    </li>
                );
            })}
        </ul>
    );
}

/** The session directory's own name for `MISSION.md`: it is the mission, not a file name. */
export const SESSION_NAMES: Record<string, string> = { "MISSION.md": "Mission" };
