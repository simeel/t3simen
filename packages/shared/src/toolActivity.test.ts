import { describe, expect, it } from "vite-plus/test";

import {
  classifyToolActivity,
  externalMcpEffect,
  mcpReplyPreview,
  mergeToolActivityData,
} from "./toolActivity.ts";

describe("toolActivity", () => {
  it("classifies from kind and toolName without sniffing titles", () => {
    expect(classifyToolActivity({ data: { kind: "read" } })).toBe("read");
    expect(classifyToolActivity({ data: { toolName: "Grep" } })).toBe("search");
    expect(classifyToolActivity({ data: { toolName: "Read" } })).toBe("read");
    for (const toolName of ["github.read_file", "mongodb.find", "mcp__github__read_file"]) {
      expect(classifyToolActivity({ data: { toolName } })).toBe("other");
    }
    expect(classifyToolActivity({ title: "Find", data: {} })).toBe("other");
  });

  it("keeps the previous rawInput when a later update is empty and replaces it otherwise", () => {
    expect(
      mergeToolActivityData({ rawInput: { path: "src/a.ts" } }, { rawInput: {}, kind: "read" }),
    ).toEqual({
      rawInput: { path: "src/a.ts" },
      kind: "read",
    });
    expect(
      mergeToolActivityData({ rawInput: { path: "src/a.ts" } }, { rawInput: { startLine: 4 } }),
    ).toEqual({ rawInput: { startLine: 4 } });
  });

  it.each([
    ["mcp__bloc-salgsadmin__add_note", {}, "write"],
    ["mcp__bloc__bloc_group_attendance_save", {}, "write"],
    ["mcp__bloc-tickets__reply_to_support_ticket", {}, "write"],
    ["mcp__bloc-tickets__reply_to_support_ticket", { sendNow: true }, "send"],
    ["mcp__bloc-tickets__reply_to_support_chat", {}, "send"],
    ["mcp__gmail__send_message", {}, "send"],
    ["mcp__bloc__bloc_group_message", {}, "send"],
    ["mcp__gmail__trash_message", {}, "write"],
    ["mcp__gmail__get_message", {}, undefined],
    ["mcp__bloc-salgsadmin__update_agreement_status", { dryRun: true }, undefined],
    ["mcp__bloc__bloc_list_members", {}, undefined],
    ["mcp__bloc__bloc_fee_overview", {}, undefined],
    ["mcp__t3-code__t3_thread_group", {}, undefined],
    ["Write", {}, undefined],
  ])("classifies %s %j as %s", (toolName, input, expected) => {
    expect(externalMcpEffect(toolName, input)).toBe(expected);
  });

  it("reads a reply tool's message, target and notes", () => {
    expect(
      mcpReplyPreview("mcp__bloc-tickets__reply_to_support_ticket", {
        ticketId: "2190",
        message: "Hei!",
        workNotes: "- Sjekket kundekortet",
      }),
    ).toEqual({
      target: { kind: "ticket", id: "2190" },
      message: "Hei!",
      notes: "- Sjekket kundekortet",
    });
    expect(mcpReplyPreview("mcp__bloc-tickets__get_support_ticket", { message: "x" })).toBe(
      undefined,
    );
  });
});
