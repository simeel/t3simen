import { describe, expect, it } from "vite-plus/test";

import { readAgentLog, requestPrompt } from "./agent";

const request = (nonce: string, ticketId = "2190") =>
  requestPrompt({
    nonce,
    kind: "reply",
    ticketId,
    count: 2,
    instruction: "Draft a reply.",
    data: { ticket: { subject: "<b>Hi</b>" } },
  });

const answer = (requestId: string, ticketId = "2190") =>
  [
    "Here is a draft.",
    "```bloc-draft",
    JSON.stringify({ requestId, ticketId, kind: "reply", value: "Hei!" }),
    "```",
  ].join("\n");

describe("readAgentLog", () => {
  it("accepts an answer only after the request that named it", () => {
    const log = readAgentLog([
      { role: "assistant", text: answer("aaaa") },
      { role: "user", text: request("aaaa") },
      { role: "assistant", text: answer("aaaa") },
    ]);
    expect(log.answers).toHaveLength(1);
    expect(log.answers[0]?.value).toBe("Hei!");
    expect(log.pending).toEqual([]);
  });

  it("ignores blocks for another ticket or an unknown request, and data cannot open a tag", () => {
    const log = readAgentLog([
      { role: "user", text: request("bbbb") },
      { role: "assistant", text: `${answer("bbbb", "999")}\n${answer("zzzz")}` },
    ]);
    expect(log.answers).toEqual([]);
    expect(log.unparsed.map((entry) => entry.nonce)).toEqual(["bbbb"]);
    expect(request("cccc")).not.toContain("<b>");
  });

  it("keeps a request pending while the reply streams", () => {
    const log = readAgentLog([
      { role: "user", text: request("dddd") },
      { role: "assistant", text: answer("dddd"), streaming: true },
    ]);
    expect(log.pending.map((entry) => entry.nonce)).toEqual(["dddd"]);
  });
});
