import { describe, expect, test } from "bun:test";
import {
  approveTicket,
  createTicket,
  draftTicket,
  formatTicketSummary,
  readTicket,
  readTicketLogs,
  rerunTicket,
  verifyTicket,
} from "../../src/ticket.js";

describe("EmmeTicket client wrapper", () => {
  test("forwards unified Engine ticket methods and formats state summary", async () => {
    const calls: Array<{ method: string; params: unknown }> = [];
    const fakeClient = {
      async request(method: string, params?: unknown) {
        calls.push({ method, params });
        if (method === "emme/ticketLogs") {
          return { ticket_id: 7, entries: [], next_cursor: 0, has_more: false, total_available: 0 };
        }
        return {
          ticket_id: 7,
          project_root: "/tmp/proj",
          run_id: 1,
          attempt_id: 100,
          previous_attempt_id: 0,
          fn_id: "fn00000011",
          fn_bits: 17,
          fn_label: "inc",
          profile: "secure_editable",
          base_revision: 1,
          current_revision: 1,
          authorized_span_start: 10,
          authorized_span_end: 80,
          log_cursor: 3,
          state: "verified",
          sensitive: false,
          has_blocking_external_effects: false,
          external_effects_acknowledged: false,
          owner_approved: false,
          draft_hash: "abcdef1234567890",
          verified_hash: "abcdef1234567890",
        };
      },
    };

    const uri = "file:///tmp/proj/src/main.mw";
    const t = await createTicket(fakeClient, uri, { node_id: "fn00000011", fault_summary: "oob" });
    expect(formatTicketSummary(t)).toBe("Ticket #7 [verified] fn=inc rev=1 attempt=100 hash=abcdef123456");
    await readTicket(fakeClient, uri, 7);
    await draftTicket(fakeClient, uri, 7, "$1 + 1");
    await verifyTicket(fakeClient, uri, 7);
    await approveTicket(fakeClient, uri, 7, { expected_hash: "abcdef1234567890" });
    await rerunTicket(fakeClient, uri, 7);
    await readTicketLogs(fakeClient, uri, 7, 1, 16);

    expect(calls.map((c) => c.method)).toEqual([
      "emme/ticketCreate",
      "emme/ticketRead",
      "emme/ticketDraft",
      "emme/ticketVerify",
      "emme/ticketApprove",
      "emme/ticketRerun",
      "emme/ticketLogs",
    ]);
  });
});
