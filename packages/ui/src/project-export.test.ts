// Goal: the download of the export panel has the daemon's file name and exactly the bytes
// of its text. A download that re-encoded or trimmed the text would fail this.
import { expect, it } from "vitest";

import { exportDownload } from "./project-export.ts";

it("names the download as the daemon does and keeps the text byte for byte", async () => {
    const text = "# café\nname: webshop\nrepos:\n  web:\n    path: ~/code/web\n\n";
    const download = exportDownload({ file_name: "webshop.spinner.yaml", text, warnings: [] });
    expect(download.name).toBe("webshop.spinner.yaml");
    expect(download.blob.type).toBe("application/yaml");
    const bytes = new Uint8Array(await download.blob.arrayBuffer());
    expect([...bytes]).toEqual([...new TextEncoder().encode(text)]);
});
