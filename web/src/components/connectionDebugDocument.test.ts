import { describe, expect, it } from "vitest";

import { buildConnectionDebugDocument } from "./connectionDebugDocument";

describe("connection debug document", () => {
  it("renders empty connection groups", () => {
    const html = buildConnectionDebugDocument({ ssh: [], sftp: [] });
    expect(html).toContain("No SSH connections");
    expect(html).toContain("No SFTP connections");
  });

  it("escapes connection and message data before inserting HTML", () => {
    const html = buildConnectionDebugDocument(
      {
        ssh: [
          {
            id: 'id"><script>',
            kind: "action",
            site: "<lab>",
            vm: "vm&1",
            service: null,
            action: null,
            user: "ops",
            host: "10.0.0.1",
            port: 22,
            state: "running",
            message: "<img src=x>",
            started_at: null,
            updated_at: null,
          },
        ],
        sftp: [],
      },
      "<b>failure</b>",
    );
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img src=x>");
    expect(html).not.toContain("<b>failure</b>");
    expect(html).toContain("&lt;lab&gt;");
    expect(html).toContain("&lt;b&gt;failure&lt;/b&gt;");
  });
});
