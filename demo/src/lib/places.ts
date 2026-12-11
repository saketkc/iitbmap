import type { Feature, Polygon } from "geojson";
import { IITB_BUILDINGS, IITB_FOOD, FOOD_NAMES, NON_FOOD_AMENITIES, buildingCentroid, inCampusBbox, type Route, type RoutingProfile } from "../../../src/index";
import { haversineMeters } from "../../../src/geo";
import { buildingSlug, slugFromPathname } from "./building-url";
import { decodeDigipin } from "./digipin";

export const MY_LOCATION_LABEL = "My current location";
/** "My current location", or a shorter way of typing it: "my location", "current location". */
export const isMyLocation = (value: string): boolean => /^(my )?(current )?location$/i.test(value.trim());
export const SITE_TITLE = "IIT Bombay Campus Map";

const FOOD_SQUARES: Feature<Polygon>[] = IITB_FOOD.features.map((f) => {
  const [x, y] = f.geometry.coordinates, d = 2e-5;
  const ring = [[x - d, y - d], [x + d, y - d], [x + d, y + d], [x - d, y + d], [x - d, y - d]];
  return { type: "Feature", properties: f.properties, geometry: { type: "Polygon", coordinates: [ring] } };
});

/** Shapes of the places currently shown: buildings (filtered by `only`, or all if null) and food squares (`foodOnly` drops banks). */
export function placeShapes(only: Set<string> | null = null, food: "all" | "foodOnly" | "none" = "all"): Feature[] {
  const buildings = only ? IITB_BUILDINGS.features.filter((f) => only.has(f.properties?.name)) : IITB_BUILDINGS.features;
  const foods =
    food === "none"
      ? []
      : food === "foodOnly"
        ? FOOD_SQUARES.filter((f) => !NON_FOOD_AMENITIES.includes(f.properties?.amenity))
        : FOOD_SQUARES;
  return [...buildings, ...foods];
}

/** A building, else a food place, by name (any case). */
export function findPlace(name: string): Feature<Polygon> | undefined {
  const key = name.trim().toLowerCase();
  const named = (f: Feature) => f.properties?.name?.toLowerCase() === key;
  return (IITB_BUILDINGS.features.find(named) as Feature<Polygon> | undefined) ?? FOOD_SQUARES.find(named);
}

/** Buildings first, so a shared name resolves to the building. */
export const PLACE_NAMES = [...new Set([
  ...IITB_BUILDINGS.features.flatMap((f) => (f.properties?.name ? [f.properties.name as string] : [])),
  ...FOOD_NAMES,
])];

/** The place a /b/<slug>/ share page is for. */
export function placeFromPathname(pathname: string): string | undefined {
  const slug = slugFromPathname(pathname);
  return slug ? placeForSlug(slug) : undefined;
}

/** The place whose share page is b/<slug>/; the first name per slug wins. */
export function placeForSlug(slug: string): string | undefined {
  // reversed: Map keeps the last entry per key
  placeBySlug ??= new Map(PLACE_NAMES.map((name) => [buildingSlug(name), name] as const).reverse());
  return placeBySlug.get(slug);
}
let placeBySlug: Map<string, string> | undefined;

export function findPlaceCentroid(name: string): [number, number] | undefined {
  const feature = findPlace(name);
  return feature ? buildingCentroid(feature) : undefined;
}

/** A building or food place name, or an on-campus DIGIPIN, as [lng, lat]. */
export function resolvePlace(value: string): [number, number] | undefined {
  const place = findPlaceCentroid(value);
  if (place) return place;
  const pin = decodeDigipin(value);
  return pin && inCampusBbox(pin[1], pin[0]) ? pin : undefined;
}

/** Why resolvePlace found nothing, worded for the error line. */
export function unresolvedMessage(value: string): string {
  const pin = decodeDigipin(value);
  return pin && !inCampusBbox(pin[1], pin[0])
    ? `DIGIPIN ${value.trim().toUpperCase()} is outside IIT Bombay. The map covers the campus only.`
    : `No place called "${value.trim()}". Pick one from the list, or type a DIGIPIN.`;
}

/** "40 m", "1.2 km": to the nearest 10 m, and never "0 m". */
export const formatMetres = (m: number): string => {
  const r = Math.round(m / 10) * 10;
  return r < 1000 ? `${r || 10} m` : `${(m / 1000).toFixed(1)} km`;
};

/** "250 m, about 3 min walking". */
export function formatRouteInfo(route: Route, profile: RoutingProfile, sep = ", "): string {
  const m = route.distanceMeters;
  const distance = formatMetres(m);
  // a driver walks the ends that follow no road
  const c = route.coordinates;
  const onFoot = profile === "walk" ? m : Math.min(m, haversineMeters(c[0], c[1]) + haversineMeters(c[c.length - 2], c[c.length - 1]));
  const minutes = Math.max(1, Math.round((onFoot / 5000 + (m - onFoot) / 20000) * 60));
  return `${distance}${sep}about ${minutes} min ${profile === "walk" ? "walking" : "driving"}`;
}
