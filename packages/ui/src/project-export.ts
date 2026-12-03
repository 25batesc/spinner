// The export panel's download as data: the name of the file a person sends, and its bytes.
// Pure; `ProjectExport.tsx` draws the panel.
import type { ProjectExportResponse } from "@spinner/protocol";

export interface ExportDownload {
    /** `<name>.spinner.yaml`, as the daemon names it. */
    name: string;
    /** The text as it is, byte for byte. */
    blob: Blob;
}

export function exportDownload(answer: ProjectExportResponse): ExportDownload {
    return {
        name: answer.file_name,
        blob: new Blob([answer.text], { type: "application/yaml" }),
    };
}
