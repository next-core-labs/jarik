import { describe, expect, it } from "vitest";

import { groupByBucket, isDeleteConfirmed } from "./account-deletion";

describe("isDeleteConfirmed", () => {
  it("accepts the word with spaces or tatweel around it", () => {
    expect(isDeleteConfirmed("حذف")).toBe(true);
    expect(isDeleteConfirmed("  حـذف ")).toBe(true);
  });

  it("rejects anything else", () => {
    for (const typed of ["", " ", "حذ", "حذف الحساب", "delete"]) {
      expect(isDeleteConfirmed(typed)).toBe(false);
    }
  });
});

describe("groupByBucket", () => {
  it("groups the files by bucket", () => {
    expect(
      groupByBucket([
        { bucket: "avatars", name: "u/a.jpg" },
        { bucket: "listing-media", name: "x/1.jpg" },
        { bucket: "avatars", name: "u/b.jpg" },
      ]),
    ).toEqual([
      ["avatars", ["u/a.jpg", "u/b.jpg"]],
      ["listing-media", ["x/1.jpg"]],
    ]);
  });

  it("splits a bucket past the storage limit without losing a file", () => {
    const files = Array.from({ length: 2300 }, (_, i) => ({ bucket: "b", name: `${i}` }));
    const groups = groupByBucket(files);
    expect(groups.map(([, names]) => names.length)).toEqual([1000, 1000, 300]);
    expect(new Set(groups.flatMap(([, names]) => names)).size).toBe(2300);
  });

  it("returns nothing for an empty or malformed answer", () => {
    expect(groupByBucket([])).toEqual([]);
    expect(groupByBucket(null)).toEqual([]);
    expect(groupByBucket([null, { bucket: "b" }])).toEqual([]);
  });
});
