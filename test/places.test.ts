import { describe, expect, it } from "vitest";
import { findPlaceCentroid, formatRouteInfo, isMyLocation, PLACE_NAMES, placeShapes, unresolvedMessage } from "../demo/src/lib/places";
import { IITB_FOOD } from "../src/food";
import type { Route } from "../src/index";

describe("food places", () => {
  it("resolve to their own point and are listed", () => {
    const quantum = IITB_FOOD.features.find((f) => f.properties.name === "Quantum Cafe")!;
    const [x, y] = findPlaceCentroid("quantum cafe")!;
    expect(x).toBeCloseTo(quantum.geometry.coordinates[0], 7);
    expect(y).toBeCloseTo(quantum.geometry.coordinates[1], 7);
    expect(PLACE_NAMES).toContain("Quantum Cafe");
  });
});

describe("formatRouteInfo", () => {
  const route = (distanceMeters: number, door: [number, number] = [72.91, 19.13]): Route => ({ coordinates: [[72.91, 19.13], [72.91, 19.13], door], distanceMeters, streets: [], junctions: [] });
  it("gives metres under a kilometre and at least a minute", () => {
    expect(formatRouteInfo(route(248), "walk")).toBe("250 m, about 3 min walking");
    expect(formatRouteInfo(route(996), "walk")).toMatch(/^1\.0 km,/);
    expect(formatRouteInfo(route(40), "drive")).toBe("40 m, about 1 min driving");
    expect(formatRouteInfo(route(1432), "walk")).toBe("1.4 km, about 17 min walking");
  });
  it("times a driver's walk from the road at walking pace", () => {
    // ~111 m from the road to the door
    expect(formatRouteInfo(route(1000), "drive")).toBe("1.0 km, about 3 min driving");
    expect(formatRouteInfo(route(1000, [72.91, 19.131]), "drive")).toBe("1.0 km, about 4 min driving");
  });
});

describe("unresolvedMessage", () => {
  it("says an off-campus DIGIPIN is outside, and anything else is unknown", () => {
    expect(unresolvedMessage(" 39j-438-tjc7 ")).toBe("DIGIPIN 39J-438-TJC7 is outside IIT Bombay. The map covers the campus only.");
    expect(unresolvedMessage("zzz")).toMatch(/^No place called "zzz"/);
  });
});

describe("isMyLocation", () => {
  it("takes the short ways of typing it, and nothing else", () => {
    for (const v of ["My current location", "my location", " Current location ", "location"]) expect(isMyLocation(v)).toBe(true);
    for (const v of ["", "my", "Hostel 1", "my locations"]) expect(isMyLocation(v)).toBe(false);
  });
});

describe("placeShapes", () => {
  const names = (features: ReturnType<typeof placeShapes>) => new Set(features.map((f) => f.properties?.name));
  it("excludes hidden food places and non-food banks in food-only mode", () => {
    expect(names(placeShapes())).toContain("Amul parlour");
    expect(names(placeShapes())).toContain("State Bank of India");
    expect(names(placeShapes(null, "none"))).not.toContain("Amul parlour");
    expect(names(placeShapes(null, "none"))).toContain("Gymkhana");
    expect(names(placeShapes(new Set(["Gymkhana"]), "none"))).toEqual(new Set(["Gymkhana"]));
    const foodOnly = names(placeShapes(new Set(), "foodOnly"));
    expect(foodOnly).toContain("Amul parlour");
    expect(foodOnly).not.toContain("State Bank of India");
    expect(foodOnly).not.toContain("Gymkhana");
  });
});
