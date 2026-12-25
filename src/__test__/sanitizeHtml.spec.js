// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { sanitizeHtml } from "@/utils/sanitizeHtml";

describe("sanitizeHtml", () => {
  it("removes scripts and event handlers", () => {
    const clean = sanitizeHtml('<p>hi</p><img src="x" onerror="alert(1)"><script>alert(1)</script><a href="javascript:alert(1)">x</a>');
    expect(clean).toContain("<p>hi</p>");
    expect(clean).not.toMatch(/onerror|<script|javascript:/i);
  });

  it("keeps the formatting Jira sends", () => {
    expect(sanitizeHtml("<p><b>a</b></p><ul><li>b</li></ul>")).toBe("<p><b>a</b></p><ul><li>b</li></ul>");
  });

  it("handles values that are not strings", () => {
    expect(sanitizeHtml(undefined)).toBe("");
    expect(sanitizeHtml({ type: "doc" })).toBe("");
  });
});
