import { expect, test } from "vitest";
import { bytes, parent, placeOf } from "./files";

test("sizes read like in the file explorer", () => {
  expect([0, 1536, 5 * 1024 ** 2, 41.6 * 1024 ** 3, 1.5 * 1024 ** 4].map(bytes)).toEqual(["0 KB", "2 KB", "5.0 MB", "42 GB", "1.5 TB"]);
});

test("the place for new days comes from the last project", () => {
  expect(placeOf("F:\\Misthios\\Videos\\AVL Day 3\\day.rallycut")).toBe("F:\\Misthios\\Videos");
  expect(placeOf("F:\\AVL Day 3\\day.rallycut")).toBe("F:\\");
  expect(parent("F:\\")).toBe("F:\\");
  expect(placeOf("/home/me/day/day.rallycut")).toBe("/home/me");
});
