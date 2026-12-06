import type { EmmeEngineClient } from "./engine-client.js";

export type TicketStateName =
  | "recorded"
  | "draft"
  | "verified"
  | "stale"
  | "awaiting_owner"
  | "running"
  | "succeeded"
  | "failed"
  | "unknown";

export interface EmmeTicketSummary {
  ticket_id: number;
  project_root: string;
  run_id: number;
  attempt_id: number;
  previous_attempt_id: number;
  fn_id: string;
  fn_bits: number;
  fn_label: string;
  profile: string;
  base_revision: number;
  current_revision: number;
  authorized_span_start: number;
  authorized_span_end: number;
  log_cursor: number;
  state: TicketStateName;
  sensitive: boolean;
  has_blocking_external_effects: boolean;
  external_effects_acknowledged: boolean;
  owner_approved: boolean;
  draft_hash: string;
  verified_hash: string;
  draft_body?: string;
  verified?: boolean;
  error?: string;
  reinvoked?: boolean;
  outcome?: string;
  exit_value?: number;
  diagnostic?: string;
}

export interface TicketLogEntry {
  cursor: number;
  actor: string;
  phase: string;
  message: string;
}

export interface TicketLogPage {
  ticket_id: number;
  entries: TicketLogEntry[];
  next_cursor: number;
  has_more: boolean;
  total_available: number;
}

export async function createTicket(
  client: Pick<EmmeEngineClient, "request">,
  uri: string,
  params: {
    node_id?: string;
    label?: string;
    fault_summary?: string;
    has_blocking_external_effects?: boolean;
  },
): Promise<EmmeTicketSummary> {
  return await client.request("emme/ticketCreate", { uri, ...params }) as EmmeTicketSummary;
}

export async function readTicket(
  client: Pick<EmmeEngineClient, "request">,
  uri: string,
  ticket_id: number,
): Promise<EmmeTicketSummary> {
  return await client.request("emme/ticketRead", { uri, ticket_id }) as EmmeTicketSummary;
}

export async function draftTicket(
  client: Pick<EmmeEngineClient, "request">,
  uri: string,
  ticket_id: number,
  body: string,
): Promise<EmmeTicketSummary> {
  return await client.request("emme/ticketDraft", { uri, ticket_id, body }) as EmmeTicketSummary;
}

export async function verifyTicket(
  client: Pick<EmmeEngineClient, "request">,
  uri: string,
  ticket_id: number,
): Promise<EmmeTicketSummary> {
  return await client.request("emme/ticketVerify", { uri, ticket_id }) as EmmeTicketSummary;
}

export async function approveTicket(
  client: Pick<EmmeEngineClient, "request">,
  uri: string,
  ticket_id: number,
  options: { expected_hash?: string; acknowledge_external_effects?: boolean } = {},
): Promise<EmmeTicketSummary> {
  return await client.request("emme/ticketApprove", { uri, ticket_id, ...options }) as EmmeTicketSummary;
}

export async function rerunTicket(
  client: Pick<EmmeEngineClient, "request">,
  uri: string,
  ticket_id: number,
): Promise<EmmeTicketSummary> {
  return await client.request("emme/ticketRerun", { uri, ticket_id }) as EmmeTicketSummary;
}

export async function readTicketLogs(
  client: Pick<EmmeEngineClient, "request">,
  uri: string,
  ticket_id: number,
  cursor = 0,
  limit = 32,
): Promise<TicketLogPage> {
  return await client.request("emme/ticketLogs", { uri, ticket_id, cursor, limit }) as TicketLogPage;
}

export function formatTicketSummary(ticket: EmmeTicketSummary): string {
  const hash = ticket.verified_hash !== "none" ? ticket.verified_hash.slice(0, 12) : "unverified";
  return `Ticket #${ticket.ticket_id} [${ticket.state}] fn=${ticket.fn_label || ticket.fn_id} rev=${ticket.base_revision} attempt=${ticket.attempt_id} hash=${hash}`;
}
