/** Pure, VS Code-independent tree model and URI helpers for the Emme Explorer view. */

export interface NsNode {
  label: string;
  kind?: string;
  id?: string;
  signature?: string;
  rev?: number;
  ns_id?: string;
  path?: string;
  has_contract?: boolean;
  has_utest?: boolean;
  test_warning_none?: boolean;
  border_red?: boolean;
  border_blue?: boolean;
  border_yellow?: boolean;
  children?: NsNode[];
}

export const PROJECTION_SCHEME = "emme";
export const NAMESPACE_TAB_SCHEME = "emme-ns";
export const NODE_TAB_SCHEME = "emme-node";
export const IDENT_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function isProjectedScheme(scheme: string): boolean {
  return scheme === PROJECTION_SCHEME || scheme === NODE_TAB_SCHEME;
}

/** Strips .mw extensions from display names so raw canonical files never appear in the Emme view. */
export function cleanDisplayLabel(raw: string): string {
  return raw.endsWith(".mw") ? raw.slice(0, -3) : raw;
}

/**
 * Normalizes the Engine tree so the Emme Explorer shows ONLY `main` (without `.mw`)
 * and user-created Namespaces + their mapped entities, hiding config/manifest files.
 */
export function normalizeExplorerTree(raw: NsNode[]): NsNode[] {
  const out: NsNode[] = [];
  for (const node of raw) {
    if (node.kind === "error") {
      out.push(node);
      continue;
    }
    if (node.kind === "main" || node.label === "main" || node.label === "main.mw") {
      out.push({
        ...node,
        label: "main",
        kind: "main",
        children: (node.children ?? [])
          .filter((c) => !c.label.endsWith(".conf.mw") && c.label !== "engine.template.mw")
          .map((c) => ({ ...c, label: cleanDisplayLabel(c.label) })),
      });
      continue;
    }
    if (node.kind === "namespace") {
      out.push({
        ...node,
        label: cleanDisplayLabel(node.label),
        kind: "namespace",
        children: (node.children ?? [])
          .filter((c) => !c.label.endsWith(".conf.mw"))
          .map((c) => ({ ...c, label: cleanDisplayLabel(c.label) })),
      });
    }
  }
  return out;
}

/** Builds a clean virtual URI for opening a Namespace as an editable tab without exposing `.mw` paths. */
export function buildNamespaceTabUriString(rootFileUri: string, nsId: string, nsLabel: string): string {
  const safeLabel = encodeURIComponent(cleanDisplayLabel(nsLabel));
  const query = new URLSearchParams({ root: rootFileUri, ns: nsId }).toString();
  return `${NAMESPACE_TAB_SCHEME}:/${safeLabel}?${query}`;
}

export function parseNamespaceTabQuery(query: string): { root?: string; ns?: string } {
  const params = new URLSearchParams(query);
  return {
    root: params.get("root") ?? undefined,
    ns: params.get("ns") ?? undefined,
  };
}

/** Builds a label-only virtual URI for opening an entity or main tab without exposing canonical IDs or `.mw`. */
export function buildNodeTabUriString(label: string, physicalFileUri: string, nodeId?: string): string {
  const safeLabel = encodeURIComponent(cleanDisplayLabel(label));
  const params = new URLSearchParams({ path: physicalFileUri });
  if (nodeId) params.set("id", nodeId);
  return `${NODE_TAB_SCHEME}:/${safeLabel}?${params.toString()}`;
}

export function parseNodeTabQuery(query: string): { path?: string; id?: string } {
  const params = new URLSearchParams(query);
  return {
    path: params.get("path") ?? undefined,
    id: params.get("id") ?? undefined,
  };
}

/** Formats concise status description for an entity item in the Explorer tree. */
export function formatEntityDescription(node: NsNode): string {
  const tags: string[] = [];
  if (node.border_red) tags.push("FAIL");
  if (node.has_contract || node.border_blue) tags.push("contract");
  if ((node.border_yellow || (!node.has_utest && !node.test_warning_none)) && node.kind === "fn") {
    tags.push("no utest");
  }
  if (node.rev !== undefined) tags.push(`r${node.rev}`);
  return tags.join(" · ");
}

/**
 * Resolves the physical project anchor URI from active document or workspace folders,
 * preferring Emme.conf.mw / src/main.mw / main.mw over a random file's parent directory.
 */
export function selectProjectAnchor(candidates: {
  activeFileUri?: string;
  workspaceRoots: string[];
  existingEntries: string[];
}): string | undefined {
  if (candidates.existingEntries.length > 0) {
    return candidates.existingEntries[0];
  }
  if (candidates.activeFileUri) {
    return candidates.activeFileUri;
  }
  if (candidates.workspaceRoots.length > 0) {
    return candidates.workspaceRoots[0];
  }
  return undefined;
}
