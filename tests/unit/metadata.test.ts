import { describe, expect, test } from "bun:test";
import { findEmmeMetadataLines } from "../../src/metadata.js";

describe("Emme metadata projection markers", () => {
  test("finds engine records without treating ordinary attributes as metadata", () => {
    const source = "[fn_id: fna3f7c2e19b4d08e6]\nfn sum:\n[owner: fna3f7c2e19b4d08e6]\nlet x = 1.\n";
    expect(findEmmeMetadataLines(source)).toEqual([
      { start: 0, end: 27 },
      { start: 36, end: 63 }
    ]);
  });
});
