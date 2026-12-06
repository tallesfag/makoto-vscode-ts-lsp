import { expect, test } from "bun:test";
import { isProjectedScheme } from "../../src/explorer-model.js";

test("projection synchronization accepts file and node projections and excludes namespaces", () => {
  expect(isProjectedScheme("emme")).toBe(true);
  expect(isProjectedScheme("emme-node")).toBe(true);
  expect(isProjectedScheme("emme-ns")).toBe(false);
  expect(isProjectedScheme("file")).toBe(false);
});
