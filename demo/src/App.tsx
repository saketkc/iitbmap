import * as React from "react";
import type maplibregl from "maplibre-gl";
import { ArrowUpDown, Car, Clock, CloudDownload, Code, Download, Flag, Footprints, MapPin, Navigation, QrCode, Settings, Share2, Star, TrainFront, Utensils, X } from "lucide-react";

import {
  getCampusStyle,
  setCampusTheme,
  CAMPUS_MAX_BOUNDS,
  MIN_ZOOM,
  MAX_ZOOM,
  STOREY_M,
  filterBuildings,
  setFoodLabelsVisible,
  setFoodHighlight,
  FOOD_DOT_LAYER_ID,
  FOOD_LABEL_LAYER_ID,
  type FoodProps,
  setBuildings3d,
  setTerrainShown,
  registerCampusImages,
  refreshCampusSources,
  IITB_BUILDINGS,
  IITB_FOOD,
  storeysByName,
  inCampusBbox,
  applyMapEdits,
  IITB_EDITS,
  type MapEdits,
  type Route,
  type RoutingProfile,
} from "../../src/index";
import { readSharedRoute, routeLink, writeSharedRoute, type SharedRoute } from "@/lib/route-url";
import { buildingSlug, placeLink } from "@/lib/building-url";
import { decodeDigipin, encodeDigipin } from "@/lib/digipin";
import { OFFLINE_OK, useOfflineSave } from "@/lib/use-offline-save";
import { whenIdle } from "@/lib/offline";
import { ROUTE_ARROW_LAYER_ID, ROUTE_HIT_LAYER_ID, ROUTE_LAYER_ID, ROUTE_LEG_LAYER_ID, arrowColor, drawRoomFloor, drawRouteLayer, routeColor } from "@/lib/route-layer";
import { DARK_QUERY, INSTALL_HINT, readThemePref, useStoredFlag, writeThemePref, type InstallPromptEvent, type ThemePref } from "@/lib/prefs";
import { DigipinHint, FoldedLine, FoodDetails, LINK, LabeledInput, NEW_TAB, TurnIcon } from "@/components/panel-parts";
import { BOOKING_URL, findRoomHit, findRooms, floorBand, officeHit, roomDetail, roomTitle, roomIndex, roomsByFloor, type RoomData, type RoomHit, type RoomIndex } from "@/lib/rooms";
import { addRecent, loadPlaces, storePlaces, toggleSaved } from "@/lib/saved-places";
import { foodPopup } from "@/lib/food-popup";
import { applySheet } from "@/lib/sheet";
import { EDIT_ENABLED, downloadEdits, loadEdits, saveEdits } from "@/lib/edits";
import { REVIEW_ENABLED, installReview } from "@/lib/review";
import { drawDraft, installEditor } from "@/lib/editor";
import { EditPanel } from "@/components/edit-panel";
import { MY_LOCATION_LABEL, PLACE_NAMES, isMyLocation, findPlace, findPlaceCentroid, placeShapes, placeFromPathname, unresolvedMessage, formatRouteInfo, resolvePlace } from "@/lib/places";
import { isFolded, panelMode } from "@/lib/panel-mode";
import { cn, toErrorMessage } from "@/lib/utils";
import { haversineMeters } from "../../src/geo";
import { centreText, freeCentre, placeAt, zoomText, type RouteHit } from "@/lib/map-keys";
import { OFF_ROUTE_M, routeProgress, turnLine, viaLabels, withLandmarks } from "@/lib/guidance";
import { askForCompass, speak } from "@/lib/walking";
import { useGuidance } from "@/lib/use-guidance";
import { GEO_DENIED, gateNoteText, spokenStatus } from "@/lib/announcement";
import { PALETTE } from "../../src/style";

// the routing graph is its own chunk, fetched after first paint
const routingModule = import("../../src/routing");
// so is the map library, so the panel paints without it
const maplibreModule = import("maplibre-gl");
// set once the map library loads, before the map exists
let MapLibre: typeof import("maplibre-gl");

import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { BuildingList } from "@/components/building-list";
import { RoomList } from "@/components/room-list";
import { BUILDING_GROUPS, FOOD_FEATURES, FOOD_GROUPS } from "@/lib/building-groups";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { BuildingCombobox, type ExtraSuggestion } from "@/components/building-combobox";

// map filter chips: the building list's groups, plus food places
const SHOW_OPTIONS = [...BUILDING_GROUPS.map(({ id, label }) => ({ id: id as string, label })), { id: "food", label: "Food" }];
const SHOW_ALL = SHOW_OPTIONS.map((o) => o.id);

const FOOD_PLACE_NAMES = new Set(IITB_FOOD.features.map((f) => f.properties.name));
const shownGroupsOf = (shown: string[]) => BUILDING_GROUPS.filter((g) => shown.includes(g.id));
const PITCH_3D = 55;
const START_VIEW = { center: [72.9115, 19.1288] as [number, number], zoom: 15.5, pitch: 50 };
// what a phone's start screen frames: hostels to the academic area and hillside
const CAMPUS_CORE: [[number, number], [number, number]] = [[72.9065, 19.1295], [72.92, 19.139]];
// runs north of the plan sheet; a phone's panel covers the top of the map
const PHONE_MAX_BOUNDS: [[number, number], [number, number]] = [[72.898, 19.12], [72.924, 19.157]];
const sheetApplied = applySheet(IITB_BUILDINGS, IITB_FOOD);

const askName = () => window.prompt("Building name")?.trim() || null;

// named on the destination pin's caption; its map label is left off
let captionedBuilding: string | undefined;

function applyShown(map: maplibregl.Map, shown: string[]) {
  const groups = shownGroupsOf(shown);
  filterBuildings(map, groups.length === BUILDING_GROUPS.length ? null : groups.flatMap((g) => g.names), captionedBuilding);
  setFoodLabelsVisible(map, shown.includes("food"));
  setFoodHighlight(map, isFoodOnly(shown));
}

const isFoodOnly = (shown: string[]) => shown.length === 1 && shown[0] === "food";

// the URL the page opened with: a shared link names a place or a route
const START_URL = new URL(window.location.href);
// a shared room ("room=A906"), reopened once the room index loads
const START_ROOM = START_URL.searchParams.get("room");
// ?embed: map only, for an <iframe> on another site; the badge opens the full app
const EMBED = START_URL.searchParams.has("embed");
const FULL_URL = (() => {
  const url = new URL(START_URL);
  url.searchParams.delete("embed");
  return url.href;
})();

// Opened via a /b/<slug>/ share page: that place is the destination.
const sharedPlace = placeFromPathname(window.location.pathname);
/** A QR code (directionsLink): readSharedRoute starts it from my location; without one it falls back to the Main Gate. */
const QR_DIRECTIONS = !!sharedPlace && START_URL.searchParams.has("directions");

interface RouteState {
  routes: Route[];
  selectedIndex: number;
  /** "from Hostel 1 to Gymkhana": the places these routes were found for; the fields may since have moved on */
  between?: string;
}

/** Start is a ringed dot and the destination a pin, so they differ in shape as well as colour; the theme effect sets the colours. */
function setMarker(map: maplibregl.Map, marker: maplibregl.Marker | null, coords: [number, number], kind: "start" | "end", name: string, caption: Caption | null = null): maplibregl.Marker {
  if (marker) {
    marker.setLngLat(coords);
  } else {
    const element = Object.assign(document.createElement("div"), { className: `${kind}-marker` });
    if (kind === "end") element.append(document.createElement("span"));
    marker = new MapLibre.Marker({ element, anchor: kind === "end" ? "bottom" : "center" }).setLngLat(coords).addTo(map);
  }
  const el = marker.getElement();
  el.setAttribute("role", "img");
  if (kind === "end") setCaption(marker, caption, name);
  else el.setAttribute("aria-label", `Start: ${name}`);
  return marker;
}

/** The destination pin's caption: what was picked, then its floor, storeys, seats or hours. */
type Caption = [title: string, detail: string];
function setCaption(marker: maplibregl.Marker, caption: Caption | null, name = "") {
  const el = marker.getElement();
  el.querySelector(".marker-caption")?.remove();
  el.setAttribute("aria-label", `Destination: ${caption ? caption.filter(Boolean).join(", ") : name}`);
  if (!caption) return;
  const box = Object.assign(document.createElement("div"), { className: "marker-caption" });
  const [title, detail] = caption;
  box.append(Object.assign(document.createElement("strong"), { textContent: title }));
  if (detail) box.append(Object.assign(document.createElement("small"), { textContent: detail }));
  el.append(box);
}

// one at a time: food-list picks would stack them
let foodPopupOpen: maplibregl.Popup | null = null;
function openFoodPopup(map: maplibregl.Map, props: FoodProps, at: [number, number]) {
  foodPopupOpen?.remove();
  const popup = new MapLibre.Popup({ maxWidth: "240px", focusAfterOpen: false }).setLngLat(at).setDOMContent(foodPopup(props)).addTo(map);
  const el = popup.getElement();
  // MapLibre detaches the content before firing close (which blurs it first), so check focus before removal
  const remove = popup.remove.bind(popup);
  popup.remove = () => {
    const hadFocus = el.contains(document.activeElement);
    remove();
    if (hadFocus && map.getCanvas().isConnected) map.getCanvas().focus();
    return popup;
  };
  el.addEventListener("keydown", (e) => e.key === "Escape" && popup.remove());
  foodPopupOpen = popup;
}

// panel starts open and routes fit beside it from this width up
const WIDE_SCREEN = "(min-width: 640px)";
// phones fold the panel after routing, upright or on their side
const FOLD_SCREEN = "(max-width: 639px), (max-height: 500px)";
const FIT_PADDING = 48;
const REPO_URL = "https://github.com/saketkc/iitbmap";
const NEW_ISSUE_URL = `${REPO_URL}/issues/new`;

/** Where directions start for someone outside the campus. */
const GATE = "Main Gate (Gate 2)";

// beyond this the fix can't place you on the right path
const ROUGH_FIX_M = 50;

export default function App() {
  const mapContainerRef = React.useRef<HTMLElement>(null);
  const mapRef = React.useRef<maplibregl.Map | null>(null);
  const panelRef = React.useRef<HTMLDivElement>(null);
  // isStyleLoaded() stays false until every tile loads
  const styleReadyRef = React.useRef(false);
  const fromMarkerRef = React.useRef<maplibregl.Marker | null>(null);
  const toMarkerRef = React.useRef<maplibregl.Marker | null>(null);
  const geolocateRef = React.useRef<maplibregl.GeolocateControl | null>(null);
  const [mapReady, setMapReady] = React.useState(false);
  const lastRoutedFixRef = React.useRef<{ at: [number, number]; to: string; profile: RoutingProfile; room?: string } | null>(null);
  // autofill "from" once per destination, so clearing it sticks
  const autoFromForRef = React.useRef<string | null>(null);

  const [themePref, setThemePref] = React.useState<ThemePref>(readThemePref);
  const [systemDark, setSystemDark] = React.useState(() => DARK_QUERY.matches);
  const dark = themePref === "system" ? systemDark : themePref === "dark";

  React.useEffect(() => {
    const onChange = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    DARK_QUERY.addEventListener("change", onChange);
    return () => DARK_QUERY.removeEventListener("change", onChange);
  }, []);

  React.useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
    // browser bar colour
    const background = getComputedStyle(document.documentElement).getPropertyValue("--background").trim();
    document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((meta) => (meta.content = background));
    const c = PALETTE[dark ? "dark" : "light"];
    for (const [name, value] of [["--marker-line", c.route], ["--marker-pin", c.pin], ["--marker-fill", c.markerFill]]) {
      document.documentElement.style.setProperty(name, value);
    }
    const map = mapRef.current;
    if (map && styleReadyRef.current) setCampusTheme(map, dark);
    for (const id of [ROUTE_LAYER_ID, ROUTE_LEG_LAYER_ID]) if (map?.getLayer(id)) map.setPaintProperty(id, "line-color", routeColor(dark));
    if (map?.getLayer(ROUTE_ARROW_LAYER_ID)) map.setPaintProperty(ROUTE_ARROW_LAYER_ID, "text-color", arrowColor(dark));
  }, [dark]);
  const [shown, setShown] = React.useState(SHOW_ALL);
  const listGroups = React.useMemo(() => shownGroupsOf(shown), [shown]); // stable, so BuildingList's memo holds
  const [buildings3d, setBuildings3dOn] = React.useState(true);
  const [terrain, setTerrain] = React.useState(false);
  const [tileUrlDraft, setTileUrlDraft] = React.useState(() =>
    import.meta.env.DEV && import.meta.env.VITE_LOCAL_TILES ? `${window.location.origin}/tiles/{z}/{x}/{y}.pbf` : "",
  );
  const [glyphsUrlDraft, setGlyphsUrlDraft] = React.useState(() => (import.meta.env.DEV ? "/fonts/{fontstack}/{range}.pbf" : ""));

  const [fromValue, setFromValue] = React.useState("");
  const [toValue, setToValue] = React.useState(sharedPlace ?? START_URL.searchParams.get("to") ?? "");
  const [myLocation, setMyLocation] = React.useState<[number, number] | null>(null);
  const [accuracy, setAccuracy] = React.useState(0);
  // a denied permission disables MapLibre's button without an error event
  const [geoDenied, setGeoDenied] = React.useState(false);
  React.useEffect(() => {
    let stop = () => {};
    navigator.permissions
      ?.query({ name: "geolocation" })
      .then((status) => {
        const update = () => setGeoDenied(status.state === "denied");
        update();
        status.addEventListener("change", update);
        stop = () => status.removeEventListener("change", update);
      })
      .catch(() => {}); // no Permissions API: the error event still covers failures
    return () => stop();
  }, []);
  const [profile, setProfile] = React.useState<RoutingProfile>("walk");
  const [routeState, setRouteState] = React.useState<RouteState>({ routes: [], selectedIndex: 0 });
  const selectedRoute = routeState.routes[routeState.selectedIndex];
  const [routing, setRouting] = React.useState<Awaited<typeof routingModule> | null>(null);
  // every route search clears error, so this needs its own flag
  const [routingFailed, setRoutingFailed] = React.useState(false);
  React.useEffect(() => {
    // a failed chunk (offline on a first visit, campus not saved) otherwise leaves Directions waiting
    routingModule.then(setRouting, () => setRoutingFailed(true));
  }, []);
  const [error, setError] = React.useState("");
  const [mapProblem, setMapProblem] = React.useState("");
  // a QR scan with no location started from the gate
  const [gateNote, setGateNote] = React.useState(false);
  const [linkCopied, setLinkCopied] = React.useState(false);
  // shown only while the announcement it interrupts is unchanged
  const [mapNote, setMapNote] = React.useState<{ text: string; n: number; over: string } | null>(null);
  const [mapHint, setMapHint] = React.useState("");
  // a map note waits until a fresh announcement has been read
  const announcementKeyRef = React.useRef({ current: "", changedAt: 0 }).current;
  const [manualLink, setManualLink] = React.useState("");
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const [directions, setDirections] = React.useState(false);
  // phones fold the panel to a one-line summary so the route stays visible
  const [collapsed, setCollapsed] = React.useState(false);
  const foldOnPhone = () => {
    if (window.matchMedia(FOLD_SCREEN).matches) setCollapsed(true);
  };
  const foldUnlessTyping = () => {
    if (!(document.activeElement instanceof HTMLInputElement)) foldOnPhone();
  };
  const [editing, setEditing] = React.useState(false);
  const [drawing, setDrawing] = React.useState<[number, number][] | null>(null);
  const [edits, setEdits] = React.useState<MapEdits>(() => (EDIT_ENABLED ? loadEdits() : IITB_EDITS));
  const [editHistory, setEditHistory] = React.useState<MapEdits[]>([]);

  const commitEdits = (next: MapEdits) => {
    setEditHistory((h) => [...h, edits]);
    setEdits(next);
    saveEdits(next);
  };
  const undoEdit = () => {
    const prev = editHistory.at(-1);
    if (!prev) return;
    setEditHistory((h) => h.slice(0, -1));
    setEdits(prev);
    saveEdits(prev);
  };
  const addBuilding = (geometry: GeoJSON.Polygon, building: string) => {
    const name = askName();
    if (name) commitEdits({ ...edits, added: [...edits.added, { type: "Feature", properties: { name, building }, geometry }] });
  };
  const pinLabel = (name: string, at: [number, number] | null) => {
    const { [name]: _, ...pins } = edits.pins;
    commitEdits({ ...edits, pins: at ? { ...pins, [name]: at } : pins });
  };
  const moveFood = (name: string, at: [number, number] | null) => {
    const { [name]: _, ...food } = edits.food ?? {};
    commitEdits({ ...edits, food: at ? { ...food, [name]: at } : food });
  };
  const finishDrawing = () => {
    if (!drawing || drawing.length < 3) return;
    addBuilding({ type: "Polygon", coordinates: [[...drawing, drawing[0]]] }, "yes");
    setDrawing(null);
  };

  const applyStyleOverrides = () => {
    const map = mapRef.current;
    if (!map) return;
    try {
      setError("");
      const style = getCampusStyle({ dark, tileUrl: tileUrlDraft || undefined, glyphsUrl: glyphsUrlDraft || undefined });
      styleReadyRef.current = false;
      // a diffed setStyle skips style.load, which redraws the route
      map.setStyle(style, { diff: false });
    } catch (err) {
      setError(toErrorMessage(err));
    }
  };

  const fromIsMe = isMyLocation(fromValue);
  const fromPlace = fromIsMe ? myLocation : resolvePlace(fromValue);
  const toName = findPlace(toValue)?.properties?.name as string | undefined;
  const foodPlace = toName ? IITB_FOOD.features.find((f) => f.properties.name === toName)?.properties : undefined;
  // a picked room or office, shown while To is still its building
  const [room, setRoom] = React.useState<RoomHit | null>(null);
  const shownRoom = room && room.building === toName ? room : null;
  // the QR page opens on the picked place's card
  const qrPageLink = `${import.meta.env.BASE_URL}qr/${toName ? `#${buildingSlug(toName)}` : ""}`;
  const qrLabel = toName ? `Print a QR code for ${toName}` : "Print QR codes for buildings";
  const toPlace = shownRoom?.at ?? resolvePlace(toValue);
  const hasRoute = routeState.routes.length > 0;
  const mode = panelMode({ directions, collapsed, hasPlace: !!toPlace, hasRoute, awaitingFix: fromIsMe && !myLocation });
  const compact = isFolded(mode);
  // what the last step and the arrival line call the place
  const destination = shownRoom ? `${roomTitle(shownRoom)}, ${toValue.trim()}` : toValue.trim();
  const steps = React.useMemo(
    // a turn by a building is easier to find without seeing the map
    () => (selectedRoute && routing ? withLandmarks(routing.routeSteps(selectedRoute, destination), IITB_BUILDINGS.features) : []),
    [selectedRoute, routing, destination],
  );
  const hasChoice = routeState.routes.length > 1;
  const otherProfile = profile === "walk" ? { profile: "drive" as const, label: "Switch to driving", Icon: Car } : { profile: "walk" as const, label: "Switch to walking", Icon: Footprints };
  const pickedPlace = toPlace ? toValue.trim() : "";
  // a picked place folds to one line
  React.useEffect(() => {
    if (pickedPlace) foldUnlessTyping();
  }, [pickedPlace]);
  // a mode change or fold unmounts the pressed control; keep focus in the panel, off <body>
  const lastFocused = React.useRef<Element | null>(null);
  React.useEffect(() => {
    if (focusPending.current || lastFocused.current?.isConnected !== false) return;
    lastFocused.current = null; // once: a stale one would pull focus later
    if (document.activeElement && document.activeElement !== document.body) return;
    (document.getElementById("foldedLine") ?? document.getElementById("panelTitle"))?.focus();
  });
  // a place picked from the list, a chip or the map is said; typing already hears the field
  const [placeSpoken, setPlaceSpoken] = React.useState("");
  React.useEffect(() => {
    setPlaceSpoken(pickedPlace && !(document.activeElement instanceof HTMLInputElement) ? `${pickedPlace} selected` : "");
  }, [pickedPlace]);
  const showGateNote = gateNote && fromValue.trim() === GATE;
  const appBase = new URL(import.meta.env.BASE_URL, window.location.origin);
  const sharedRoute = (routeIndex: number): SharedRoute => ({ from: fromValue.trim(), to: toValue.trim(), profile, routeIndex, room: shownRoom?.room });

  const pushRouteUrl = (routeIndex: number) => {
    window.history.pushState(null, "", routeLink(appBase, sharedRoute(routeIndex)));
  };

  // route links use the share Worker when configured, so the preview shows the route
  // a picked room rides along as "room=", so the link reopens it
  const shareUrl = () => placeOrRouteUrl().href;
  const placeOrRouteUrl = (): URL => {
    const worker = import.meta.env.VITE_SHARE_URL;
    if (routeState.routes.length === 0) {
      if (findPlaceCentroid(toValue)) {
        // with a room, the Worker's preview names it; static pages know only the building
        if (!shownRoom || !worker) return placeLink(appBase, toValue.trim(), shownRoom?.room);
        const url = new URL("p", worker);
        url.searchParams.set("to", toValue.trim());
        url.searchParams.set("room", shownRoom.room);
        return url;
      }
      const url = new URL(appBase);
      if (decodeDigipin(toValue)) url.searchParams.set("to", toValue.trim());
      return url;
    }
    const route = sharedRoute(routeState.selectedIndex);
    return worker ? writeSharedRoute(new URL("r", worker), route) : routeLink(appBase, route);
  };

  // GitHub's new-issue form, filled with this page's link; a shown route titles it
  const issueLink = () => {
    const url = new URL(NEW_ISSUE_URL);
    if (routeState.routes.length > 0) {
      url.searchParams.set("title", `Wrong route: ${fromIsMe ? MY_LOCATION_LABEL : fromValue.trim()} → ${toValue.trim()} (${profile})`);
    }
    url.searchParams.set("body", `**What's wrong?**\n\n\n**Link:** ${shareUrl()}\n**Browser:** ${navigator.userAgent}`);
    return url.href;
  };

  const shareLink = async () => {
    const url = shareUrl();
    // phones get the share sheet (WhatsApp, Messages...)
    if (navigator.share && window.matchMedia("(pointer: coarse)").matches) {
      try {
        await navigator.share({ title: document.title, url });
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      setLinkCopied(true);
      setTimeout(() => setLinkCopied(false), 2000);
    } catch {
      // clipboard refused (page not focused, or blocked): hand the link over to copy by hand
      setManualLink(url);
    }
  };

  // needs no map: routes, steps and guidance work before it loads, or if it never can
  const computeRoute = (routeIndex: number, { pushUrl, fit, fold = true }: { pushUrl: boolean; fit: boolean; fold?: boolean }) => {
    const map = mapRef.current;
    setError("");

    const to = toPlace;
    if (!fromPlace) {
      if (!fromIsMe) setError(unresolvedMessage(fromValue)); // waiting for a GPS fix isn't an error
      return;
    }
    if (!to) {
      setError(unresolvedMessage(toValue));
      return;
    }

    if (fromIsMe && !inCampusBbox(fromPlace[1], fromPlace[0])) return; // the panel says so
    if (!routing) return; // the effects re-run once it loads
    const found = routing.findRoutes(fromPlace, to, profile, 3);
    if (found.length === 0) {
      setRouteState((s) => ({ ...s, routes: [] }));
      setError(profile === "drive" ? "No road for cars reaches there. Try Walk." : "No mapped path connects these two places.");
      return;
    }

    const nextIndex = Math.min(routeIndex, found.length - 1);
    // the same route again (the map loading, a debounced repeat) leaves a panel the user has opened alone
    // latest, not this closure's: the debounce timer holds an older render
    const { routes: shownRoutes, selectedIndex } = latestRef.current.routeState;
    const shown = shownRoutes[selectedIndex];
    const changed = !shown || shown.distanceMeters !== found[nextIndex].distanceMeters || shown.coordinates[0].join() !== found[nextIndex].coordinates[0].join();
    setRouteState({ routes: found, selectedIndex: nextIndex, between: `from ${fromIsMe ? "your location" : fromValue.trim()} to ${destination}` });
    if (pushUrl) pushRouteUrl(nextIndex);
    if (changed && fold) foldUnlessTyping();

    if (map) showRouteOnMap(map, found, fit); // else style.load shows it
  };

  /** The end markers and, if asked, a fit; the line itself is drawn by the routeState effect or style.load. */
  const showRouteOnMap = (map: maplibregl.Map, routes: Route[], fit: boolean) => {
    // the GPS dot marks a live start, and moves
    if (fromIsMe || !fromPlace) {
      fromMarkerRef.current?.remove();
      fromMarkerRef.current = null;
    } else fromMarkerRef.current = setMarker(map, fromMarkerRef.current, fromPlace, "start", fromValue.trim());
    if (toPlace) toMarkerRef.current = setMarker(map, toMarkerRef.current, toPlace, "end", toValue.trim(), caption);
    // after the panel folds, so the fit uses the space it frees
    if (fit) requestAnimationFrame(() => fitClear(map, routes.flatMap((r) => r.coordinates)));
  };

  /** Fits the points in the map area the panel and the building list leave visible. */
  const fitClear = (map: maplibregl.Map, coords: [number, number][]) => {
    const bounds = coords.reduce((b, c) => b.extend(c), new MapLibre.LngLatBounds(coords[0], coords[0]));
    const wide = window.matchMedia(WIDE_SCREEN).matches;
    const panel = panelRef.current?.getBoundingClientRect();
    // the panel sits beside the map when wide, over its top otherwise
    const panelRight = wide ? (panel?.right ?? 0) : 0;
    const panelBottom = wide ? 0 : (panel?.bottom ?? 0);
    const listLeft = wide ? document.getElementById("building-list")?.getBoundingClientRect().left : undefined;
    const listWidth = listLeft === undefined ? 0 : window.innerWidth - listLeft;
    map.fitBounds(bounds, {
      padding: { top: panelBottom + FIT_PADDING, right: listWidth + FIT_PADDING, bottom: FIT_PADDING, left: panelRight + FIT_PADDING },
    });
  };

  const changeShown = (next: string[]) => {
    setShown(next);
    const map = mapRef.current;
    if (map && styleReadyRef.current) applyShown(map, next);
  };
  const foodOnly = isFoodOnly(shown);
  const toggleFood = () => {
    changeShown(foodOnly ? SHOW_ALL : ["food"]);
    const map = mapRef.current;
    if (foodOnly || !map) return;
    // after the food list opens, so the fit clears it
    requestAnimationFrame(() => fitClear(map, FOOD_FEATURES.map((f) => f.geometry.coordinates as [number, number])));
  };
  const pickFood = (name: string) => {
    setToValue(name);
    const f = IITB_FOOD.features.find((f) => f.properties.name === name);
    if (f && mapRef.current) openFoodPopup(mapRef.current, f.properties, f.geometry.coordinates as [number, number]);
  };

  // a recompute after a style reload keeps the selected route
  const pickRoute = (i: number) => {
    setRouteState((s) => ({ ...s, selectedIndex: i }));
    pushRouteUrl(i);
  };

  const clearRoute = () => {
    lastRoutedFixRef.current = null; // or the next fix near the last one counts as already searched
    setRouteState({ routes: [], selectedIndex: 0 });
    fromMarkerRef.current?.remove();
    toMarkerRef.current?.remove();
    fromMarkerRef.current = null;
    toMarkerRef.current = null;
  };

  // the pressed button unmounts with the mode change; land focus on the field that replaces it
  const focusPending = React.useRef(false); // the lost-focus recovery waits for it
  const focusField = (id: string) => {
    focusPending.current = true;
    requestAnimationFrame(() => {
      focusPending.current = false;
      document.getElementById(id)?.focus();
    });
  };
  const openDirections = () => {
    setCollapsed(false);
    setDirections(true);
    focusField("fromInput");
  };
  // clear From too, or style.load re-routes
  const exitDirections = () => {
    setDirections(false);
    setCollapsed(false);
    setFromValue("");
    clearRoute();
    focusField("toInput");
  };

  const onFix = (pos: GeolocationPosition) => {
    // a fix that barely moved keeps the old state, so the app doesn't render per fix
    const at: [number, number] = [pos.coords.longitude, pos.coords.latitude];
    setMyLocation((old) => (old && haversineMeters(old, at) < 2 ? old : at));
    // to 10 m: the off-route and wrong-way margins grow with it, with no step at the "rough" line
    setAccuracy(Math.round(pos.coords.accuracy / 10) * 10);
  };
  // a QR scan without location starts at the gate; an updater, since this can fire before From renders
  const fallBackToGate = () => {
    if (!QR_DIRECTIONS) return;
    setGateNote(true); // said with the route, so the user knows where it starts; shown only while From is the gate
    setFromValue((v) => (isMyLocation(v) ? GATE : v));
  };

  React.useEffect(() => {
    let cancelled = false;
    let removeMap = () => {};
    let watch: number | undefined;
    // first fix at page load, so a QR scan's gate fallback doesn't wait for tiles
    let firstFix: GeolocationPosition | null = null;
    let mapLoaded = false;
    const trackIfOnCampus = () => {
      if (mapLoaded && firstFix && inCampusBbox(firstFix.coords.latitude, firstFix.coords.longitude)) geolocateRef.current?.trigger();
    };
    // tracking would pull the camera off a shared place or route; the location button still starts it
    // an embed never prompts for location unasked
    if (!EMBED && !((sharedPlace || START_URL.searchParams.has("to")) && readSharedRoute(START_URL)?.from !== MY_LOCATION_LABEL)) {
      if (!navigator.geolocation) fallBackToGate();
      else
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            if (cancelled) return;
            // use this fix now; tracking's first can be slow (cold GPS) or never come
            onFix(pos); // off campus, the panel then says the user is outside
            firstFix = pos;
            trackIfOnCampus();
          },
          () => cancelled || fallBackToGate(), // denied/unavailable/timed out: the location button still lets the user retry
          // ponytail: 15s covers an unanswered permission prompt; the fix itself still arrives via the button later
          { enableHighAccuracy: true, timeout: QR_DIRECTIONS ? 15000 : Infinity },
        );
    }
    // no WebGL, or the map library didn't load: search, directions and the steps need no map, and location comes straight from the browser
    const withoutMap = (err: unknown) => {
      console.warn("iitbmap: no map", err);
      if (cancelled) return;
      setMapProblem("The map can't be shown on this device. Search, directions and step-by-step still work.");
      if (EMBED) return;
      if (!navigator.geolocation) return fallBackToGate();
      let fixed = false;
      watch = navigator.geolocation.watchPosition(
        (pos) => {
          fixed = true;
          onFix(pos);
        },
        // only before any fix: a gap in the signal mid-walk must not move the start to the gate
        () => fixed || fallBackToGate(),
        { enableHighAccuracy: true, timeout: 15000 },
      );
    };
    maplibreModule.then((mod) => {
      if (cancelled) return;
      // the UMD build arrives as the module's default export
      MapLibre = mod.default ?? mod;
      if (!mapContainerRef.current) return;
      let style;
      try {
        style = getCampusStyle({ dark, tileUrl: tileUrlDraft || undefined, glyphsUrl: glyphsUrlDraft || undefined });
      } catch (err) {
        setError(toErrorMessage(err));
        return;
      }

      const sharedCentroid = sharedPlace ? findPlaceCentroid(sharedPlace) : undefined;
      const phone = !EMBED && !window.matchMedia(WIDE_SCREEN).matches;
      let map: maplibregl.Map;
      try {
        map = new MapLibre.Map({
        container: mapContainerRef.current,
        style,
        center: sharedCentroid ?? START_VIEW.center,
        zoom: sharedCentroid ? 17 : START_VIEW.zoom,
        pitch: buildings3d ? (sharedCentroid ? PITCH_3D : START_VIEW.pitch) : 0,
        minZoom: MIN_ZOOM,
        maxZoom: MAX_ZOOM,
        maxBounds: phone ? PHONE_MAX_BOUNDS : CAMPUS_MAX_BOUNDS,
        // in a host page, plain scroll and one-finger drag scroll the page
        cooperativeGestures: EMBED,
        // options replace MapLibre's defaults, so compact and its own credit are restated
        attributionControl: { compact: true, customAttribution: ['<a href="https://maplibre.org/">MapLibre</a>', `<a href="${REPO_URL}">Source on GitHub</a>`] },
        });
      } catch (err) {
        withoutMap(err);
        return;
      }
      mapRef.current = map;
      removeMap = () => map.remove();
      // a phone on its side: the panel covers the left of the map
      const sideways = !phone && !EMBED && window.matchMedia("(max-height: 500px)").matches;
      if ((phone || sideways) && !sharedCentroid) {
        const panel = panelRef.current?.getBoundingClientRect();
        const top = phone ? (panel?.bottom ?? 0) + 12 : 12;
        const left = sideways ? (panel?.right ?? 0) + 12 : 12;
        map.fitBounds(CAMPUS_CORE, { padding: { top, right: 12, bottom: 12, left }, animate: false });
      }
      // load-time marks
      performance.mark("map-created");
      map.once("idle", () => performance.mark("map-idle"));
      registerCampusImages(map);
      // layer listeners outlive setStyle, so register once
      for (const id of [FOOD_DOT_LAYER_ID, FOOD_LABEL_LAYER_ID]) {
        map.on("click", id, (e) => {
          const f = e.features?.[0];
          if (!f || f.geometry.type !== "Point" || latestRef.current.editing || REVIEW_ENABLED || EMBED) return; // edit mode drags it; review mode opens its form
          const props = f.properties as FoodProps;
          // a shown route keeps its destination, as with buildings; the tap may be for a route line under the dot
          if (!latestRef.current.routeState.routes.length) setToValue(props.name); // the Share button then copies its link
          openFoodPopup(map, props, f.geometry.coordinates as [number, number]);
        });
        map.on("mouseenter", id, () => !EMBED && (map.getCanvas().style.cursor = "pointer"));
        map.on("mouseleave", id, () => (map.getCanvas().style.cursor = ""));
      }
      map.on("click", ROUTE_HIT_LAYER_ID, (e) => {
        // where routes overlap, each tap moves to the next of them
        const hits = [...new Set((e.features ?? []).map((f) => f.properties?.index as number))].sort();
        const { routeState, editing } = latestRef.current;
        const index = hits.find((i) => i > routeState.selectedIndex) ?? hits[0];
        if (index !== undefined && index !== routeState.selectedIndex && !editing && !REVIEW_ENABLED) latestRef.current.pickRoute(index);
      });
      map.on("mouseenter", ROUTE_HIT_LAYER_ID, () => (map.getCanvas().style.cursor = "pointer"));
      map.on("mouseleave", ROUTE_HIT_LAYER_ID, () => (map.getCanvas().style.cursor = ""));
      // a tap on a building picks it; a shown route keeps its destination
      map.on("click", (e) => {
        if (latestRef.current.editing || REVIEW_ENABLED || EMBED || latestRef.current.routeState.routes.length) return;
        const name = map.queryRenderedFeatures(e.point).find((f) => findPlace(f.properties?.name ?? ""))?.properties?.name;
        if (name) setToValue(name);
      });
      if (REVIEW_ENABLED) installReview(map, MapLibre.Popup);
      if (EDIT_ENABLED) {
        installEditor(map, {
          state: () => latestRef.current,
          pin: (name, at) => latestRef.current.pinLabel(name, at),
          moveFood: (name, at) => latestRef.current.moveFood(name, at),
          addVertex: (at) => setDrawing((d) => [...(d ?? []), at]),
          nameBuilding: (geometry, building) => latestRef.current.addBuilding(geometry, building),
        });
      }
      // narrow screens open compact attribution expanded over the map; collapse it after MapLibre's resize handler
      const collapseAttribution = () => {
        const attrib = map.getContainer().querySelector(".maplibregl-ctrl-attrib.maplibregl-compact");
        attrib?.removeAttribute("open");
        attrib?.classList.remove("maplibregl-compact-show");
      };
      map.once("load", collapseAttribution);
      map.on("resize", collapseAttribution);
      if (sharedCentroid) toMarkerRef.current = setMarker(map, null, sharedCentroid, "end", sharedPlace!, caption);

      const geolocate = new MapLibre.GeolocateControl({
        positionOptions: { enableHighAccuracy: true },
        trackUserLocation: true,
      });
      map.addControl(geolocate, "bottom-right");
      // zoom without pinch or drag (WCAG 2.5.1, 2.5.7)
      map.addControl(new MapLibre.NavigationControl({ showCompass: false }), "bottom-right");
      geolocate.on("geolocate", onFix);
      geolocate.on("outofmaxbounds", onFix); // a fix off the map: the panel offers the Main Gate as the start
      // MapLibre labels these markers without a role; it makes them once, on the first fix
      geolocate.once("geolocate", () => {
        const dot = map.getContainer().querySelector(".maplibregl-user-location-dot");
        dot?.setAttribute("role", "img");
        dot?.setAttribute("aria-label", "Your location");
        map.getContainer().querySelector(".maplibregl-user-location-accuracy-circle")?.setAttribute("aria-hidden", "true");
      });
      geolocate.on("error", () => {
        if (isMyLocation(latestRef.current.fromValue)) setError("Can't get your location. Allow location access, or type where you are in From.");
      });
      geolocateRef.current = geolocate;

      map.on("dragstart", foldOnPhone);
      // right-click, or a long press: iOS Safari fires no contextmenu
      const dropPin = (at: maplibregl.LngLat) => {
        // a shown route keeps its destination, as a tap does
        if (EMBED || latestRef.current.editing || latestRef.current.routeState.routes.length || !inCampusBbox(at.lat, at.lng)) return;
        navigator.vibrate?.(10);
        setToValue(encodeDigipin([at.lng, at.lat]));
      };
      {
        // an embed picks nothing, so it only announces zooms
        const canvas = map.getCanvas();
        const container = map.getContainer();
        // a region keeps NVDA and JAWS in browse mode, which eats the arrows
        canvas.setAttribute("role", "application");
        canvas.setAttribute("aria-roledescription", "map");
        canvas.setAttribute("aria-label", "Campus map");
        canvas.setAttribute("aria-describedby", "mapKeys");
        if (!EMBED) container.setAttribute("data-keys", "");
        // no compass to undo Shift+arrow rotation
        map.keyboard.disableRotation();
        const keysOff = new AbortController();
        const listen = { signal: keysOff.signal };
        let cross: { x: number; y: number } | null = null;
        // on the chosen place if visible, so Enter there finds it
        const placeCross = () => {
          const whole = container.getBoundingClientRect();
          // an open building list covers the right of the map
          const list = document.getElementById("building-list")?.getBoundingClientRect();
          const right = list && list.width && list.left > whole.left + whole.width / 2 ? list.left : whole.right;
          const box = { left: whole.left, top: whole.top, right, bottom: whole.bottom, width: right - whole.left, height: whole.height };
          const panel = panelRef.current?.getBoundingClientRect() ?? null;
          let at = freeCentre(box, panel);
          const target = resolvePlace(latestRef.current.toValue);
          if (target) {
            const p = map.project(target);
            const [x, y] = [box.left + p.x, box.top + p.y];
            const underPanel = panel && x >= panel.left && x <= panel.right && y >= panel.top && y <= panel.bottom;
            if (p.x > 24 && p.y > 24 && p.x < box.width - 24 && p.y < box.height - 24 && !underPanel) at = { x: p.x, y: p.y };
          }
          cross = at;
          document.documentElement.style.setProperty("--cross-x", `${at.x}px`);
          document.documentElement.style.setProperty("--cross-y", `${at.y}px`);
        };
        const crosshair = () => {
          if (!cross) placeCross();
          return { at: cross! };
        };
        const sizeWatch = new ResizeObserver(() => placeCross());
        sizeWatch.observe(container);
        if (panelRef.current) sizeWatch.observe(panelRef.current);
        let noteN = 0;
        let noteTimer: ReturnType<typeof setTimeout> | undefined;
        let clearTimer: ReturnType<typeof setTimeout> | undefined;
        let askTimer: ReturnType<typeof setTimeout> | undefined;
        let activeNote: { text: string; over: string } | null = null;
        removeMap = () => {
          keysOff.abort();
          sizeWatch.disconnect();
          clearTimeout(noteTimer);
          clearTimeout(clearTimer);
          clearTimeout(askTimer);
          map.remove();
        };
        // keeps a zoom's words when a crosshair-only note follows within the debounce
        let pendingZoom: string | null = null;
        let pendingRest: string | null = null;
        // debounced, and held while a fresh announcement is read
        const note = (rest: string | null, zoom: string | null = null) => {
          if (zoom) pendingZoom = zoom;
          pendingRest = rest;
          clearTimeout(noteTimer);
          const fire = () => {
            const wait = 1500 - (Date.now() - announcementKeyRef.changedAt);
            if (wait > 0) {
              noteTimer = setTimeout(fire, wait);
              return;
            }
            const text = [pendingZoom, pendingRest].filter(Boolean).join(" ");
            pendingZoom = pendingRest = null;
            if (!text) return;
            const n = ++noteN;
            const over = announcementKeyRef.current;
            setMapHint(text.replace(/ Press Enter.*$/, ""));
            const show = () => {
              if (over !== announcementKeyRef.current) return;
              activeNote = { text, over };
              setMapNote({ text, n, over });
              clearTimeout(clearTimer);
              clearTimer = setTimeout(() => {
                if (noteN !== n) return;
                activeNote = null;
                setMapNote((m) => (m?.n === n ? null : m));
              }, 5000);
            };
            // screen readers like VoiceOver skip a synchronous swap to identical text; clear first so it reads again
            if (activeNote && activeNote.text === text && activeNote.over === over) {
              activeNote = null;
              setMapNote(null);
              noteTimer = setTimeout(show, 50);
            } else {
              show();
            }
          };
          noteTimer = setTimeout(fire, 300);
        };
        const near = (at: { x: number; y: number }): [maplibregl.PointLike, maplibregl.PointLike] => [
          [at.x - 14, at.y - 14],
          [at.x + 14, at.y + 14],
        ];
        // a missing layer fires MapLibre's error event, showing the "didn't load" note
        const rendered = (at: { x: number; y: number }, layer: string) => (map.getLayer(layer) ? map.queryRenderedFeatures(near(at), { layers: [layer] }) : []);
        const routeAtCrosshair = (): RouteHit | null => {
          const { routeState } = latestRef.current;
          if (!routeState.routes.length) return null;
          const hits = [...new Set(rendered(crosshair().at, ROUTE_HIT_LAYER_ID).map((f) => f.properties?.index as number))].sort();
          // overlapping routes cycle, as taps do
          const index = hits.find((i) => i > routeState.selectedIndex) ?? hits[0];
          return index === undefined ? null : { n: index + 1, chosen: index === routeState.selectedIndex };
        };
        const nameAtCrosshair = () => {
          const { at } = crosshair();
          // food dot first: it sits on its building's roof
          const dot = rendered(at, FOOD_DOT_LAYER_ID)[0];
          const solid = map.queryRenderedFeatures([at.x, at.y]).find((f) => f.layer.type === "fill-extrusion" && findPlace(f.properties?.name ?? ""));
          const { lng, lat } = map.unproject([at.x, at.y]);
          const currentShown = latestRef.current.shown;
          const groups = shownGroupsOf(currentShown);
          const only = groups.length === BUILDING_GROUPS.length ? null : new Set(groups.flatMap((g) => g.names));
          const foodMode = !currentShown.includes("food") ? "none" : isFoodOnly(currentShown) ? "foodOnly" : "all";
          const shapes = placeShapes(only, foodMode);
          return ((dot ?? solid)?.properties?.name as string | undefined) ?? placeAt([lng, lat], shapes);
        };
        const say = () => centreText(nameAtCrosshair(), routeAtCrosshair(), !!latestRef.current.routeState.routes.length);
        // a click focuses it too; only keyboard or screen-reader arrival speaks
        let byPointer = false;
        canvas.addEventListener("pointerdown", () => (byPointer = true), listen);
        canvas.addEventListener(
          "focus",
          () => {
            placeCross();
            if (!byPointer && !EMBED) note(say());
          },
          listen,
        );
        canvas.addEventListener("blur", () => (byPointer = false), listen);
        // so a press at a limit is announced
        let asked: "in" | "out" | null = null;
        let moving = false;
        const ask = (dir: "in" | "out") => {
          if (moving && asked && asked !== dir) {
            asked = null;
            return;
          }
          asked = dir;
          clearTimeout(askTimer);
          askTimer = setTimeout(() => {
            // still easing on a slow device; moveend announces the asked zoom
            if (moving) return;
            const dir = asked;
            asked = null;
            if (!dir) return;
            note(null, zoomText(map.getZoom(), map.getZoom(), viewWidth(), map.getMinZoom(), map.getMaxZoom(), dir));
          }, 600);
        };
        const viewWidth = () => {
          const b = map.getBounds();
          const lat = map.getCenter().lat;
          return haversineMeters([b.getWest(), lat], [b.getEast(), lat]);
        };
        const zoomIn = container.querySelector<HTMLButtonElement>(".maplibregl-ctrl-zoom-in");
        const zoomOut = container.querySelector<HTMLButtonElement>(".maplibregl-ctrl-zoom-out");
        let zoomButton: HTMLButtonElement | null = null;
        container.addEventListener(
          "click",
          (e) => {
            // detail 0: a screen reader's activate, aimed at the canvas centre, maybe under the panel
            if (e.target === canvas && e.detail === 0 && !EMBED) {
              e.stopPropagation();
              act();
              return;
            }
            const button = (e.target as HTMLElement).closest<HTMLButtonElement>(".maplibregl-ctrl-zoom-in, .maplibregl-ctrl-zoom-out");
            if (!button) return;
            zoomButton = button;
            ask(button === zoomIn ? "in" : "out");
          },
          { capture: true, ...listen },
        );
        canvas.addEventListener(
          "keydown",
          (e) => {
            byPointer = false;
            // Ctrl/Cmd +/- zoom the page
            if (e.ctrlKey || e.metaKey || e.altKey) return;
            if (e.key === "Escape") foodPopupOpen?.remove();
            if (e.key === "+" || e.key === "=") ask("in");
            else if (e.key === "-" || e.key === "_") ask("out");
            if (e.key === "Enter" && !e.repeat) act();
          },
          listen,
        );
        const act = () => {
          if (EMBED || latestRef.current.editing || REVIEW_ENABLED) return;
          const { at } = crosshair();
          const { routeState, toValue } = latestRef.current;
          if (routeState.routes.length) {
            const route = routeAtCrosshair();
            if (route && !route.chosen) latestRef.current.pickRoute(route.n - 1);
            else note(route ? `Route ${route.n} is already chosen.` : "No route under the crosshair. Move it onto a route line to choose that route.");
            return;
          }
          const name = nameAtCrosshair();
          if (name && name === toValue) note(`${name} is already picked.`);
          else if (name && FOOD_PLACE_NAMES.has(name)) latestRef.current.pickFood(name);
          else if (name) setToValue(name);
          else {
            const ll = map.unproject([at.x, at.y]);
            if (inCampusBbox(ll.lat, ll.lng)) dropPin(ll);
            else note("Outside the campus: no pin dropped.");
          }
        };
        // MapLibre disables a focused zoom button at its limit; focus falls to the page or stays on it
        const rescueFocus = () => {
          const button = zoomButton;
          if (!button?.disabled) return;
          const active = document.activeElement;
          if (active !== button && active !== document.body && active !== null) return;
          const other = button === zoomIn ? zoomOut : zoomIn;
          (other && !other.closest("[data-covered]") ? other : canvas).focus();
        };
        for (const button of [zoomIn, zoomOut]) button?.addEventListener("blur", () => setTimeout(rescueFocus), listen);
        let zoomFrom = map.getZoom();
        map.on("movestart", () => {
          moving = true;
          zoomFrom = map.getZoom();
        });
        map.on("moveend", (e) => {
          moving = false;
          rescueFocus();
          const user = "originalEvent" in e && !!e.originalEvent;
          if (!user) {
            // after a fly-to, back onto the chosen place, quietly
            if (document.activeElement === canvas) placeCross();
            return;
          }
          const zoom = zoomText(zoomFrom, map.getZoom(), viewWidth(), map.getMinZoom(), map.getMaxZoom(), asked);
          asked = null;
          clearTimeout(askTimer);
          const centre = !EMBED && document.activeElement === canvas && e.originalEvent instanceof KeyboardEvent ? say() : null;
          if (zoom || centre) note(centre, zoom);
        });
      }
      map.on("contextmenu", (e) => dropPin(e.lngLat));
      let press: ReturnType<typeof setTimeout> | undefined;
      map.on("touchstart", (e) => {
        clearTimeout(press);
        if (e.originalEvent.touches.length === 1) press = setTimeout(() => dropPin(e.lngLat), 500);
      });
      for (const type of ["touchend", "touchcancel", "movestart"] as const) map.on(type, () => clearTimeout(press));
      // Auto-track only on campus: off campus the camera would follow the user off the map.
      map.once("load", () => {
        mapLoaded = true;
        trackIfOnCampus();
      });

      // `setStyle()` replaces layers, so restore visibility/route on every load. A
      // URL-specified route (from/to populated, not yet resolved into routes) is
      // re-requested here rather than redrawn, since it hasn't been computed yet.
      map.on("style.load", () => {
        styleReadyRef.current = true;
        const current = latestRef.current;
        applyShown(map, current.shown);
        setBuildings3d(map, current.buildings3d);
        setTerrainShown(map, current.terrain);
        setCampusTheme(map, current.dark); // the theme may have changed while the style loaded
        if (current.drawing) drawDraft(map, current.drawing);
        // routes don't wait for the map: one found before it loaded is drawn here, with its markers and fit
        if (current.routeState.routes.length > 0) {
          drawRouteLayer(map, current.routeState.routes, current.routeState.selectedIndex);
          current.showRouteOnMap(map, current.routeState.routes, true);
        }
        if (current.roomFloor) drawRoomFloor(map, current.roomFloor, current.buildings3d, current.dark);
      });
      map.on("error", (e) => {
        // offline, unsaved tiles fail one by one; one message covers them
        // a plain note: a missing tile doesn't stop search or directions
        if (!navigator.onLine && "sourceId" in e) setMapProblem("You're offline, so parts of the map you haven't saved stay blank.");
        else {
          console.warn("iitbmap: map error", e.error ?? e);
          setMapProblem("Part of the map didn't load. Search and directions still work. Reload the page to try again.");
        }
      });

      setMapReady(true);
    }, withoutMap);

    return () => {
      cancelled = true;
      if (watch !== undefined) navigator.geolocation.clearWatch(watch);
      removeMap();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // the bundled snapshot stays if the sheet fails
  const [buildingStoreys, setBuildingStoreys] = React.useState(storeysByName);
  // re-read when the sheet lands, which patches hours and apps alongside storeys
  const foodDetails = React.useMemo(
    () => new Map(IITB_FOOD.features.map(({ properties: p }) => [p.name, [p.hours, p.app].filter(Boolean).join(" · ")])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [buildingStoreys],
  );
  React.useEffect(() => {
    sheetApplied.then(() => {
      if (mapRef.current) refreshCampusSources(mapRef.current);
      setBuildingStoreys(storeysByName());
    }, (err) => console.warn("iitbmap: sheet not loaded", err));
  }, []);

  React.useEffect(() => {
    if (!EDIT_ENABLED) return;
    applyMapEdits(edits);
    if (mapRef.current) refreshCampusSources(mapRef.current);
    setBuildingStoreys(storeysByName());
  }, [edits]);

  React.useEffect(() => {
    const map = mapRef.current;
    if (map && styleReadyRef.current) drawDraft(map, drawing);
  }, [drawing]);

  // Route layer sync: the single place that draws `routeState` onto the map in response
  // to state changes. `style.load` separately redraws the same way after a style reload
  // (see above), since setStyle() wipes what this effect doesn't recreate on its own.
  React.useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleReadyRef.current) return;
    drawRouteLayer(map, routeState.routes, routeState.selectedIndex);
  }, [routeState]);

  React.useEffect(() => {
    function restoreFromUrl(): boolean {
      const shared = readSharedRoute(new URL(window.location.href));
      if (!shared) return false;
      setDirections(true);
      setFromValue(shared.from);
      setToValue(shared.to);
      setProfile(shared.profile);
      setRouteState((s) => ({ ...s, selectedIndex: shared.routeIndex }));
      return true;
    }

    restoreFromUrl();

    function onPopState() {
      if (!restoreFromUrl()) {
        exitDirections();
        return;
      }
      // the route effect re-routes after render, or style.load if the style is loading
    }
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // the address bar follows the picked place; route links are pushed by pushRouteUrl
  const placeHref = directions ? null : findPlaceCentroid(toValue) ? placeLink(appBase, toValue.trim(), shownRoom?.room).href : placeOrRouteUrl().href;
  const shownHref = React.useRef(placeHref); // the first render keeps the link the page opened with
  React.useEffect(() => {
    if (placeHref === shownHref.current) return;
    shownHref.current = placeHref;
    if (!placeHref) return;
    const url = new URL(placeHref);
    for (const flag of ["embed", "edit", "review"]) if (START_URL.searchParams.has(flag)) url.searchParams.set(flag, "");
    window.history.replaceState(null, "", url);
  }, [placeHref]);

  // live directions from the GPS fix; only the first route fits the camera, so later fixes don't fight panning
  React.useEffect(() => {
    if (!directions || !myLocation || !toPlace) return;
    if (!inCampusBbox(myLocation[1], myLocation[0])) {
      if (fromIsMe && hasRoute) clearRoute(); // the panel offers the Main Gate as the start
      return;
    }
    if (!fromValue.trim() && autoFromForRef.current !== toValue) {
      autoFromForRef.current = toValue;
      setFromValue(MY_LOCATION_LABEL);
      return;
    }
    if (!fromIsMe || !routing) return; // a fix noted before the search can run would count as searched
    const last = lastRoutedFixRef.current;
    const same = last?.to === toValue && last.profile === profile && last.room === shownRoom?.room;
    // on the shown route the banner follows the fix along it; a search starts once the fix leaves it
    // a rough fix wanders off the path while the user is on it
    if (same && selectedRoute && routeProgress(selectedRoute, myLocation).off < OFF_ROUTE_M + accuracy) return;
    if (same && selectedRoute) setReroutes((n) => n + 1); // said with the new directions
    if (same && !selectedRoute && haversineMeters(last.at, myLocation) < 10) return; // no route from here; wait for a move
    lastRoutedFixRef.current = { at: myLocation, to: toValue, profile, room: shownRoom?.room };
    // leaving the chosen route is a new choice, so the shortest shows
    // only a link's own route index survives: a new place or profile starts from its shortest too
    // a reroute mid-walk leaves the panel as the user has it
    computeRoute(last ? 0 : routeState.selectedIndex, { pushUrl: false, fit: !hasRoute || !same, fold: !same });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [directions, myLocation, fromValue, toValue, profile, routing, shownRoom?.room]);

  // a shown route always matches From, To and the profile; the GPS effect owns "my location"
  React.useEffect(() => {
    if (!directions) return;
    if (!fromPlace || !toPlace) {
      if (hasRoute) clearRoute();
      return;
    }
    if (fromIsMe) return;
    lastRoutedFixRef.current = null; // back on my location, the route from this place is stale
    // typing "Hostel 1" on the way to "Hostel 12" would route and push history per exact match
    // a URL that names this route (back/forward, an opened link) routes at once
    const shared = readSharedRoute(new URL(window.location.href));
    const restored = shared?.from === fromValue.trim() && shared.to === toValue.trim() && shared.profile === profile;
    const timer = setTimeout(() => {
      if (restored) computeRoute(shared.routeIndex, { pushUrl: false, fit: true });
      else computeRoute(0, { pushUrl: true, fit: true });
    }, restored ? 0 : 300);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [directions, profile, fromValue, toValue, routing, shownRoom?.room]);

  // computeRoute owns the camera in directions mode
  React.useEffect(() => {
    const map = mapRef.current;
    if (directions || !map) return;
    if (!toPlace) {
      // a pin left behind would mark the previous place
      toMarkerRef.current?.remove();
      toMarkerRef.current = null;
      return;
    }
    toMarkerRef.current = setMarker(map, toMarkerRef.current, toPlace, "end", toValue.trim(), caption);
    map.flyTo({ center: toPlace, zoom: Math.max(map.getZoom(), 17) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toValue, directions, mapReady, shownRoom?.room]);

  // Service worker registration, production only (avoids fighting Vite's dev HMR).
  React.useEffect(() => {
    if (EMBED || import.meta.env.DEV || !("serviceWorker" in navigator)) return;
    // its install saves the whole app (sw.js), so it registers once the page has loaded and gone idle
    const register = () => whenIdle(() => navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`));
    if (document.readyState === "complete") register();
    else addEventListener("load", register, { once: true });
  }, []);

  // drives the Install suggestion and Settings entry; Chromium's own install banner still shows
  const [installPrompt, setInstallPrompt] = React.useState<InstallPromptEvent | null>(null);
  const [installDismissed, setInstallDismissed] = useStoredFlag("iitbmap-install-dismissed", false);
  const dismissInstall = () => setInstallDismissed(true);
  const canInstall = !!installPrompt || !!INSTALL_HINT;
  const promptInstall = () => installPrompt?.prompt().then(() => setInstallPrompt(null));
  React.useEffect(() => {
    const onPrompt = (e: Event) => setInstallPrompt(e as InstallPromptEvent);
    const onInstalled = () => setInstallPrompt(null);
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  const [places, setPlaces] = React.useState(loadPlaces);
  const updatePlaces = (change: (p: typeof places) => typeof places) =>
    setPlaces((p) => {
      const next = change(p);
      storePlaces(next);
      return next;
    });

  // room numbers: their own chunk, fetched once a query has a digit or a building is picked
  const [rooms, setRooms] = React.useState<RoomIndex | null>(null);
  const wantsRooms = /\d/.test(toValue) && !toName;
  React.useEffect(() => {
    if ((wantsRooms || START_ROOM || toName) && !rooms) {
      import("../../src/iitb-rooms.json").then((m) => {
        const index = roomIndex(m.default as RoomData);
        setRooms(index);
        const hit = START_ROOM && findRoomHit(index, START_ROOM, toName);
        if (hit) setRoom(hit);
      }, () => {}); // offline: the next query retries
    }
  }, [wantsRooms, toName, rooms]);
  const roomSuggestions = React.useMemo<ExtraSuggestion[]>(
    () =>
      rooms && wantsRooms
        ? findRooms(rooms, toValue).map((hit) => ({
            key: `${hit.room} ${hit.label}`,
            label: `Room ${hit.room}`,
            detail: roomDetail(hit),
            onSelect: () => {
              setRoom(hit);
              setToValue(hit.building);
            },
          }))
        : [],
    [rooms, wantsRooms, toValue],
  );
  const pickOffice = React.useCallback((alias: string) => setRoom(officeHit(alias)), []);
  const roomGroups = React.useMemo(() => (rooms && toName ? roomsByFloor(rooms, toName) : []), [rooms, toName]);
  // a room whose wing isn't known gets no band; it could name the wrong wing
  const roomFloor = React.useMemo(() => {
    const building = shownRoom && shownRoom.label === shownRoom.building && findPlace(shownRoom.building);
    return building ? floorBand(building, shownRoom.floor, STOREY_M) : null;
  }, [shownRoom]);
  const caption = React.useMemo<Caption | null>(() => {
    if (shownRoom) return [roomTitle(shownRoom), roomDetail(shownRoom)];
    if (toName) return [toName, foodDetails.get(toName) || buildingStoreys.get(toName) || ""];
    // half-typed text would label the previous pin
    return decodeDigipin(toValue) ? [toValue.trim(), ""] : null;
  }, [toValue, toName, shownRoom, foodDetails, buildingStoreys]);
  React.useEffect(() => {
    if (toMarkerRef.current) setCaption(toMarkerRef.current, caption);
    captionedBuilding = caption && caption[0] === toName ? toName : undefined;
    const map = mapRef.current;
    if (map && styleReadyRef.current) applyShown(map, shown);
  }, [caption]);
  // Bridges into MapLibre's persistent `style.load` listener, which is registered once
  // and would otherwise only ever see the state from the render it was created in.
  const latest = { fromValue, toValue, pickFood, routeState, showRouteOnMap, shown, buildings3d, terrain, pickRoute, dark, editing, drawing, pinLabel, addBuilding, moveFood, roomFloor };
  const latestRef = React.useRef(latest);
  latestRef.current = latest;
  React.useEffect(() => {
    const map = mapRef.current;
    if (map && styleReadyRef.current) drawRoomFloor(map, roomFloor, buildings3d, dark);
  }, [roomFloor, buildings3d, dark, mapReady]);
  // after a pause, so names passed while typing aren't kept
  React.useEffect(() => {
    if (!toName || EMBED) return;
    const timer = setTimeout(() => updatePlaces((p) => addRecent(p, toName)), 1500);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toName]);
  const isSaved = !!toName && places.saved.includes(toName);
  const quickPlaces = [...new Set([...places.saved, ...places.recent])].filter((n) => findPlace(n)).slice(0, 6);

  // live guidance: what to say, and when; settings for it are kept on the device
  const [announceTurns, setAnnounceTurns] = useStoredFlag("iitbmap-announce-turns", true);
  const [voice, setVoice] = useStoredFlag("iitbmap-voice", false);
  const [reroutes, setReroutes] = React.useState(0);
  const { progress: guiding, turn, arrived, arrivedText, cue } = useGuidance({
    route: selectedRoute,
    steps,
    live: directions && fromIsMe,
    at: myLocation,
    accuracy,
    destination,
    profile,
    reroutes,
    voice,
  });
  const offCampus = directions && fromIsMe && !!myLocation && !inCampusBbox(myLocation[1], myLocation[0]);

  // a fresh role=status node is often not read, so one region; a new key rereads the same words
  const announcement = spokenStatus({
    guiding: !!guiding,
    cue,
    announceTurns,
    voice,
    offCampus,
    gate: GATE,
    locating: mode === "locating" && !error,
    geoDenied,
    routeSummary:
      hasRoute && (mode === "route" || mode === "route-folded") && selectedRoute
        ? `${showGateNote ? `${gateNoteText(GATE)} ` : ""}${routeState.routes.length === 1 ? "1 route" : `${routeState.routes.length} routes`} ${routeState.between}. Route ${routeState.selectedIndex + 1}: ${formatRouteInfo(selectedRoute, profile)}`
        : null,
    placeSpoken: mode === "place" || mode === "place-folded" ? placeSpoken : null,
  });
  // after "Link copied" clears, what it covered isn't news: silent until the announcement changes
  const mutedKey = React.useRef("");
  if (announcementKeyRef.current !== announcement.key) Object.assign(announcementKeyRef, { current: announcement.key, changedAt: Date.now() });
  const shownNote = mapNote?.over === announcement.key ? mapNote : null;
  // a note made under an older announcement is dropped once a newer one comes
  React.useEffect(() => setMapNote((m) => (m && m.over !== announcement.key ? null : m)), [announcement.key]);
  if (linkCopied || shownNote) mutedKey.current = announcement.key;
  else if (announcement.key !== mutedKey.current) mutedKey.current = "";
  const vias = React.useMemo(() => viaLabels(routeState.routes), [routeState.routes]);
  const { offline, saveForOffline } = useOfflineSave(mapRef, mapReady && !EMBED);

  // on a phone a tall panel covers the zoom and locate buttons; hidden then, so focus doesn't land on them unseen (WCAG 2.4.11)
  React.useEffect(() => {
    const panel = panelRef.current;
    const map = mapRef.current;
    if (!mapReady || !panel || !map) return;
    const check = () => {
      const p = panel.getBoundingClientRect();
      for (const group of Array.from(map.getContainer().querySelectorAll<HTMLElement>(".maplibregl-ctrl-bottom-right .maplibregl-ctrl-group"))) {
        const g = group.getBoundingClientRect();
        group.toggleAttribute("data-covered", g.left < p.right && p.left < g.right && g.top < p.bottom && p.top < g.bottom);
      }
    };
    const observer = new ResizeObserver(check);
    observer.observe(panel);
    observer.observe(map.getContainer());
    return () => observer.disconnect();
  }, [mapReady]);

  const unfold = () => {
    setCollapsed(false);
    focusField("panelTitle");
  };

  // Ctrl/Cmd+K focuses search; a bare "/" would be a single-key shortcut (WCAG 2.1.4)
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "k" || !(e.metaKey || e.ctrlKey) || e.altKey) return;
      e.preventDefault();
      setCollapsed(false);
      focusField("toInput");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function useMyLocation() {
    setError("");
    setFromValue(MY_LOCATION_LABEL);
    askForCompass(); // iOS asks only from a tap; with a compass, guidance can say "to your left"
    // an off-campus fix came without tracking; ask again in case the user has since come in
    if (myLocation && inCampusBbox(myLocation[1], myLocation[0])) return;
    if (geolocateRef.current) geolocateRef.current.trigger();
    // no map, so no location control: ask the browser itself
    else navigator.geolocation?.getCurrentPosition(onFix, () => setError("Your location isn't available. Allow location for this site, or type where you are in From."), {
      enableHighAccuracy: true,
      timeout: 15000,
    });
  }

  // unlabelled: the canvas is the "Campus map" landmark
  const mapEl = (
    <>
      <section id="map" ref={mapContainerRef} />
      {EMBED ? (
        <span id="mapKeys" className="sr-only">
          Arrows move the map, plus and minus zoom.
        </span>
      ) : (
        <div id="mapHint" aria-hidden="true">
          {mapHint && <span className="block font-medium">{mapHint}</span>}
          <span id="mapKeys">Arrows move the map, plus and minus zoom. Enter picks the place under the crosshair, drops a pin there, or chooses the route line under it.</span>
        </div>
      )}
    </>
  );
  if (EMBED)
    return (
      <>
        <a
          href={FULL_URL}
          target="_blank"
          rel="noopener"
          className="absolute z-10 flex min-h-11 items-center gap-2 rounded-lg bg-card px-3 text-sm font-medium text-card-foreground shadow-[var(--float-shadow)] focus-visible:outline-2 focus-visible:outline-ring"
          style={{ top: 12, left: 12 }}
        >
          <img src={`${import.meta.env.BASE_URL}iitb-logo.svg`} alt="" className="size-6 rounded bg-white p-0.5" />
          Open IIT Bombay Campus Map
          {NEW_TAB}
        </a>
        {mapEl}
        <p id="announcer" role="status" className="sr-only">
          {mapNote && <span key={mapNote.n}>{mapNote.text}</span>}
        </p>
      </>
    );

  return (
    <>
      <Card
        ref={panelRef}
        role="main"
        aria-label="Search and directions"
        // see lastFocused: focus that vanishes with its control comes back to the panel
        onFocus={(e) => (lastFocused.current = e.target)}
        onBlur={(e) => {
          if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) lastFocused.current = null;
        }}
        data-mode={mode}
        className="absolute z-10 w-[min(320px,calc(100vw-24px))] max-sm:w-[calc(100vw-24px)] gap-0 overflow-y-auto rounded-lg p-3 shadow-[var(--float-shadow)]"
        style={{
          top: "max(12px, env(safe-area-inset-top))",
          left: "max(12px, env(safe-area-inset-left))",
          // --list-button-room: below 640px the list button floats at the bottom, and must not cover the panel's end
          maxHeight: "calc(100dvh - max(24px, env(safe-area-inset-top) + env(safe-area-inset-bottom) + 24px) - var(--list-button-room))",
        }}
      >
        <CardContent className="flex flex-col gap-3 p-0">
          {/* the folded panel has no header row */}
          {isFolded(mode) && <h1 className="sr-only">IIT Bombay Campus Map</h1>}
          {!isFolded(mode) && (
            <div className="flex flex-wrap items-center gap-2">
              {/* blue on transparent; the white backing keeps it legible in dark mode */}
              {/* the heading beside it names it */}
              <img src={`${import.meta.env.BASE_URL}iitb-logo.svg`} alt="" className="size-9 shrink-0 rounded-md bg-white p-0.5" />
              {/* unfolding lands here so a phone's keyboard stays down */}
              <h1 id="panelTitle" tabIndex={-1} className="flex-1 text-sm font-semibold leading-tight outline-hidden">IIT&nbsp;Bombay Campus&nbsp;Map</h1>
              <Button variant="ghost" size="sm" asChild>
                <a href={`${import.meta.env.BASE_URL}reach/${toName ? `?for=${encodeURIComponent(toName)}` : ""}`}>
                  <TrainFront className="size-4" />
                  Getting here
                </a>
              </Button>
            </div>
          )}
          {/* a one-time suggestion on the start screen, out of the way while navigating */}
          {mode === "search" && canInstall && !installDismissed && (
            <div className="flex items-center gap-2 rounded-md bg-secondary py-1 pr-1 pl-3 text-sm [@media(max-height:700px)]:hidden">
              <Download className="size-4 shrink-0" aria-hidden />
              <p className="min-w-0 flex-1">Install the map as an app{!installPrompt && `: ${INSTALL_HINT}`}</p>
              {installPrompt && (
                <Button variant="outline" size="sm" onClick={promptInstall}>
                  Install
                </Button>
              )}
              <Button variant="ghost" size="icon" title="Dismiss" aria-label="Dismiss the install suggestion" onClick={dismissInstall}>
                <X className="size-4" />
              </Button>
            </div>
          )}
          {guiding && (arrived || turn) && (
            <p className="rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground">
              <span className="flex items-center gap-2">
                <TurnIcon text={arrived ? "Arrive" : turn!.step.text} />
                {arrived ? arrivedText : turnLine(turn!)}
              </span>
              {!arrived && turn!.then && <span className="block text-xs font-normal">Then {turn!.then.text[0].toLowerCase() + turn!.then.text.slice(1)}</span>}
              {accuracy > ROUGH_FIX_M && <span className="block text-xs font-normal">GPS is rough here (±{accuracy} m)</span>}
            </p>
          )}
          {/* always mounted: a freshly inserted role=status is often not read */}
          <p id="announcer" role="status" className="sr-only">
            {linkCopied ? (
              "Link copied"
            ) : shownNote ? (
              <span key={`note${shownNote.n}`}>{shownNote.text}</span>
            ) : announcement.key === mutedKey.current ? (
              ""
            ) : (
              <span key={announcement.key}>{announcement.text}</span>
            )}
          </p>
          {/* with large text the button drops below the line */}
          {mode === "place-folded" && (
            <div className="flex flex-wrap items-center gap-2">
              <FoldedLine className="min-w-0 flex-1 basis-[11em]" title={pickedPlace} subtitle={shownRoom ? roomTitle(shownRoom) : undefined} label="Show search and options" onClick={unfold} />
              <Button size="icon" title="Directions" aria-label="Directions" onClick={openDirections}>
                <Navigation className="size-4" />
              </Button>
            </div>
          )}
          {mode === "route-folded" && selectedRoute && (
            <div className="flex flex-wrap items-center gap-2">
              <FoldedLine
                className="min-w-0 flex-1 basis-[11em]"
                title={
                  <>
                    {fromIsMe ? "Your location" : fromValue.trim()}
                    {/* "rightwards arrow" when read */}
                    <span aria-hidden="true"> → </span>
                    <span className="sr-only"> to </span>
                    {toValue.trim()}
                  </>
                }
                subtitle={`${formatRouteInfo(selectedRoute, profile)}${hasChoice ? ` · route ${routeState.selectedIndex + 1} of ${routeState.routes.length}` : ""}`}
                label="Edit route"
                onClick={unfold}
              />
              <Button variant="outline" size="icon" title={otherProfile.label} aria-label={otherProfile.label} onClick={() => setProfile(otherProfile.profile)}>
                <otherProfile.Icon className="size-4" />
              </Button>
            </div>
          )}
          {!compact && directions && (
            <div className="flex flex-wrap items-center gap-2">
              <BuildingCombobox
                id="fromInput"
                value={fromValue}
                onValueChange={setFromValue}
                buildingNames={PLACE_NAMES}
                placeholder="From (building, DIGIPIN, my location)"
                label="From"
                className="min-w-[10ch] flex-1"
              />
              {/* To accepts only places */}
              <Button
                variant="outline"
                size="icon"
                title="Swap From and To"
                aria-label="Swap From and To"
                disabled={fromIsMe || !fromValue.trim() || !toValue.trim()}
                onClick={() => {
                  setFromValue(toValue);
                  setToValue(fromValue);
                }}
              >
                <ArrowUpDown className="size-4" />
              </Button>
              <Button
                variant="outline"
                size="icon"
                title="Use my current location"
                aria-label="Use my current location"
                onClick={useMyLocation}
              >
                <MapPin className="size-4" />
              </Button>
            </div>
          )}
          {!compact && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <BuildingCombobox
                  id="toInput"
                  value={toValue}
                  onValueChange={setToValue}
                  onAliasPick={pickOffice}
                  buildingNames={PLACE_NAMES}
                  extra={roomSuggestions}
                  placeholder={directions ? "To (building, room or DIGIPIN)" : "Search buildings or rooms"}
                  label={directions ? "To" : "Search buildings or rooms"}
                  className="min-w-[10ch] flex-1"
                />
                {toName && (
                  <Button
                    variant="ghost"
                    size="icon"
                    title={isSaved ? "Remove from saved places" : "Save place"}
                    aria-label="Save place"
                    aria-pressed={isSaved}
                    onClick={() => updatePlaces((p) => toggleSaved(p, toName))}
                  >
                    <Star className={isSaved ? "size-4 fill-current" : "size-4"} />
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="icon"
                  id="settingsToggle"
                  title="Settings"
                  aria-label="Settings"
                  aria-expanded={settingsOpen}
                  aria-controls="settings"
                  onClick={() => {
                    // the settings open at the panel's end, far from this button; take focus there
                    if (!settingsOpen) focusField("settingsTitle");
                    setSettingsOpen((o) => !o);
                  }}
                >
                  <Settings className="size-4" />
                </Button>
              </div>

              {!toValue.trim() && quickPlaces.length > 0 && (
                <ul aria-label="Saved and recent places" className="flex flex-wrap gap-1.5 compact:snap-x compact:flex-nowrap compact:overflow-x-auto compact:pr-8 compact:[scrollbar-width:none] compact:[mask-image:linear-gradient(to_right,black_calc(100%-2rem),transparent)]">
                  {quickPlaces.map((name) => (
                    <li key={name} className="max-w-full compact:max-w-[70%] compact:shrink-0 compact:snap-start">
                      <Button variant="outline" size="sm" className="max-w-full" title={name} onClick={() => setToValue(name)}>
                        {places.saved.includes(name) ? <Star className="size-3.5 fill-current" aria-label="Saved" /> : <Clock className="size-3.5" aria-label="Recent" />}
                        <span className="truncate">{name}</span>
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
              {!toValue.trim() && (
                <p className="-mt-1 px-1 text-xs text-muted-foreground [@media(max-height:700px)]:hidden">
                  <span className="pointer-coarse:hidden">Right-click</span>
                  <span className="hidden pointer-coarse:inline">Press and hold</span> the map to drop a pin there.
                </p>
              )}
              {/* a dropped pin's To already is its DIGIPIN */}
              {shownRoom && (
                <p className="-mt-1 px-1 text-sm font-medium">
                  {roomTitle(shownRoom)}
                  {roomDetail(shownRoom, false) && ` · ${roomDetail(shownRoom, false)}`}
                  {shownRoom.seats && (
                    <>
                      {" · "}
                      <a
                        href={BOOKING_URL}
                        target="_blank"
                        rel="noopener"
                        className={cn(LINK, "font-normal")}
                      >
                        Book this room
                        {NEW_TAB}
                      </a>
                    </>
                  )}
                </p>
              )}
              {foodPlace && <FoodDetails p={foodPlace} />}
              {!decodeDigipin(toValue) && <DigipinHint label="To" place={toPlace} />}
              {roomGroups.length > 0 && <RoomList key={toName} groups={roomGroups} selected={shownRoom} onPick={setRoom} />}
              {directions && (
                <>
                  {fromIsMe && <DigipinHint label="You" place={myLocation} />}
                  <div className="flex items-center gap-2">
                    <ToggleGroup type="single" aria-label="Travel mode" value={profile} onValueChange={(v) => v && setProfile(v as RoutingProfile)} className="flex-1">
                      <ToggleGroupItem value="walk" className="flex-1">
                        <Footprints className="size-4" aria-hidden />
                        Walk
                      </ToggleGroupItem>
                      <ToggleGroupItem value="drive" className="flex-1">
                        <Car className="size-4" aria-hidden />
                        Drive
                      </ToggleGroupItem>
                    </ToggleGroup>
                    <Button variant="ghost" size="icon" title="Close directions" aria-label="Close directions" onClick={exitDirections}>
                      <X className="size-4" />
                    </Button>
                  </div>
                </>
              )}

              {/* the panel is too narrow for three labels in a row; large text wraps further */}
              <div className="flex flex-wrap gap-2">
                {/* in directions mode the route follows From, To and Walk/Drive by itself */}
                {!directions && (
                  <Button className={cn("basis-full", !toPlace && "compact:hidden")} onClick={openDirections} disabled={!toPlace}>
                    <Navigation className="size-4" />
                    Directions
                  </Button>
                )}
                <Button variant="outline" className={cn("flex-1 px-3", !toPlace && "compact:hidden")} onClick={shareLink} disabled={!toPlace}>
                  <Share2 className="size-4" />
                  {linkCopied ? "Link copied" : "Share"}
                </Button>
                <Button variant="outline" className="flex-1 px-3" asChild>
                  <a href={qrPageLink} title={qrLabel} aria-label={qrLabel}>
                    <QrCode className="size-4" />
                    QR
                  </a>
                </Button>
                <Button variant={foodOnly ? "default" : "outline"} className="flex-1 px-3" aria-pressed={foodOnly} title="Show only food places" onClick={toggleFood}>
                  <Utensils className="size-4" />
                  Food
                </Button>
              </div>
            </>
          )}

          {/* a link for an earlier destination would mislead */}
          {manualLink && manualLink === shareUrl() && (
            <div className="flex flex-col gap-1">
              <Label htmlFor="shareLink" className="text-xs text-muted-foreground">
                Copy this link
              </Label>
              <Input id="shareLink" readOnly value={manualLink} autoFocus onFocus={(e) => e.currentTarget.select()} />
            </div>
          )}
          {showGateNote && <p className="px-1 text-sm">{gateNoteText(GATE)}</p>}
          {mapProblem && <p className="px-1 text-sm text-muted-foreground">{mapProblem}</p>}
          {offCampus && (
            <div className="flex flex-col items-start gap-2 px-1 text-sm">
              <p>You're outside IIT Bombay. Directions cover the campus, from a gate inwards.</p>
              <Button variant="outline" size="sm" onClick={() => setFromValue(GATE)}>
                Start from {GATE}
              </Button>
            </div>
          )}
          {mode === "locating" && !error && (
            <p className="px-1 text-sm text-muted-foreground">
              {geoDenied ? GEO_DENIED : "Finding your location…"}
            </p>
          )}
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          {routingFailed && directions && (
            <Alert variant="destructive">
              <AlertDescription className="flex flex-col items-start gap-2">
                Directions didn't load. Check your connection, then reload the page.
                {/* a failed import() stays failed for the page's life; only a reload fetches it again */}
                <Button variant="outline" onClick={() => window.location.reload()}>
                  Reload
                </Button>
              </AlertDescription>
            </Alert>
          )}

          {mode === "route" && (
            <ToggleGroup
              type="single"
              aria-label="Route options"
              orientation="vertical"
              value={String(routeState.selectedIndex)}
              onValueChange={(v) => {
                if (!v) return;
                const i = Number(v);
                setRouteState((s) => ({ ...s, selectedIndex: i }));
                pushRouteUrl(i);
              }}
            >
              {routeState.routes.map((route, i) => (
                <ToggleGroupItem key={i} value={String(i)} className="h-auto flex-col items-start gap-0 py-1 text-left">
                  <span>{formatRouteInfo(route, profile)}</span>
                  {vias[i] && <span className="text-xs font-normal opacity-80">{vias[i]}</span>}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          )}

          {steps.length > 0 && (
            <details className="text-sm">
              <summary className="cursor-pointer text-muted-foreground py-3">Step-by-step</summary>
              <ol className="mt-1 flex max-h-64 flex-col overflow-y-auto">
                {steps.map((step, i) => (
                  <li key={i}>
                    <button
                      type="button"
                      className="flex w-full justify-between gap-2 rounded px-1 py-1 text-left hover:bg-accent min-h-11"
                      onClick={() => {
                        // stays open, as closing it drops a screen reader's focus; aim below the panel
                        const wide = window.matchMedia(WIDE_SCREEN).matches;
                        const below = wide ? 0 : (panelRef.current?.getBoundingClientRect().bottom ?? 0);
                        mapRef.current?.flyTo({ center: step.at, zoom: Math.max(mapRef.current.getZoom(), 17), offset: [0, below / 2] });
                      }}
                    >
                      <span>{step.text}</span>
                      {step.distanceMeters >= 1 && (
                        <span className="shrink-0 text-muted-foreground">{step.distanceMeters < 1000 ? `${Math.round(step.distanceMeters)} m` : `${(step.distanceMeters / 1000).toFixed(1)} km`}</span>
                      )}
                    </button>
                  </li>
                ))}
              </ol>
            </details>
          )}

          {mode === "route" && (
            <a href={issueLink()} target="_blank" rel="noopener" className="self-start rounded-sm px-1 text-sm text-muted-foreground underline underline-offset-4 outline-hidden hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring py-3">
              Report a wrong route
              {NEW_TAB}
            </a>
          )}

          {editing && (
            <EditPanel
              edits={edits}
              drawing={drawing}
              canUndo={editHistory.length > 0}
              onDraw={() => setDrawing([])}
              onFinish={finishDrawing}
              onCancel={() => setDrawing(null)}
              onUndo={undoEdit}
              onExport={() => downloadEdits(edits)}
              onDiscard={() => {
                saveEdits(null);
                setEdits(IITB_EDITS);
                setEditHistory([]);
              }}
              onClose={() => {
                setEditing(false);
                setDrawing(null);
              }}
            />
          )}

          {settingsOpen && !compact && (
            <section id="settings" aria-labelledby="settingsTitle" className="flex flex-col gap-3">
              <Separator />
              <h2 id="settingsTitle" tabIndex={-1} className="text-sm font-semibold outline-hidden">
                Settings
              </h2>
              <div className="flex items-center gap-2">
                <Checkbox id="announceTurns" checked={announceTurns} onCheckedChange={(v) => setAnnounceTurns(v === true)} />
                <Label htmlFor="announceTurns" className="min-h-11 flex-1">
                  Announce turns to screen readers while walking
                </Label>
              </div>
              <div className="flex items-center gap-2">
                <Checkbox
                  id="voice"
                  checked={voice}
                  onCheckedChange={(v) => {
                    setVoice(v === true);
                    // said from the tap: iOS lets a page speak only once a tap has started speech
                    if (v === true) speak("Turns will be spoken aloud.");
                  }}
                />
                <Label htmlFor="voice" className="min-h-11 flex-1">
                  Speak turns aloud in the phone's voice, instead of through the screen reader
                </Label>
              </div>
              <div className="flex flex-col gap-1">
                <Label id="theme-label" className="text-xs text-muted-foreground">
                  Theme
                </Label>
                <ToggleGroup
                  type="single"
                  aria-labelledby="theme-label"
                  value={themePref}
                  onValueChange={(v) => {
                    if (!v) return;
                    setThemePref(v as ThemePref);
                    writeThemePref(v as ThemePref);
                  }}
                >
                  <ToggleGroupItem value="system" className="flex-1">
                    System
                  </ToggleGroupItem>
                  <ToggleGroupItem value="light" className="flex-1">
                    Light
                  </ToggleGroupItem>
                  <ToggleGroupItem value="dark" className="flex-1">
                    Dark
                  </ToggleGroupItem>
                </ToggleGroup>
              </div>
              <div className="flex flex-col gap-1">
                <Label id="show-label" className="text-xs text-muted-foreground">
                  Show
                </Label>
                <ToggleGroup
                  type="multiple"
                  aria-labelledby="show-label"
                  className="w-full flex-wrap gap-0.5"
                  value={shown}
                  onValueChange={changeShown}
                >
                  {SHOW_OPTIONS.map((o) => (
                    <ToggleGroupItem key={o.id} value={o.id} className="flex-1">
                      {o.label}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              </div>
              <div className="flex items-center gap-2">
                <Checkbox
                  id="buildings3d"
                  checked={buildings3d}
                  onCheckedChange={(v) => {
                    const next = v === true;
                    setBuildings3dOn(next);
                    const map = mapRef.current;
                    if (!map || !styleReadyRef.current) return;
                    setBuildings3d(map, next);
                    map.easeTo(next ? { pitch: PITCH_3D } : { pitch: 0, bearing: 0 });
                  }}
                />
                <Label htmlFor="buildings3d" className="flex-1 min-h-11">
                  3D buildings
                </Label>
              </div>
              <div className="flex items-center gap-2">
                <Checkbox
                  id="terrain"
                  checked={terrain}
                  aria-describedby="terrain-note"
                  onCheckedChange={(v) => {
                    const next = v === true;
                    setTerrain(next);
                    const map = mapRef.current;
                    if (map && styleReadyRef.current) setTerrainShown(map, next);
                  }}
                />
                <Label htmlFor="terrain" className="flex-1 flex-col items-start gap-0 min-h-11 justify-center">
                  Terrain
                  <span id="terrain-note" className="text-xs font-normal text-muted-foreground">
                    Hills north of the hostels in 3D; heights above sea level
                  </span>
                </Label>
              </div>
              {OFFLINE_OK && (
                <div className="flex flex-col gap-1">
                  <Button variant="outline" size="wrap" onClick={saveForOffline} disabled={offline.phase === "saving"}>
                    <CloudDownload className="size-4" />
                    Save map for offline use
                  </Button>
                  {/* always mounted so it's announced; progress percentages are shown, not read */}
                  <p role="status" className="text-xs text-muted-foreground empty:hidden" data-phase={offline.phase}>
                    {offline.phase === "saving" ? (
                      <>
                        <span aria-hidden="true">{offline.text}</span>
                        <span className="sr-only">Saving map for offline use</span>
                      </>
                    ) : (
                      offline.text
                    )}
                  </p>
                </div>
              )}
              {installPrompt && (
                <Button variant="outline" size="wrap" onClick={promptInstall}>
                  <Download className="size-4" />
                  Install app
                </Button>
              )}
              {!installPrompt && INSTALL_HINT && (
                <p className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Download className="size-4 shrink-0" aria-hidden />
                  Install app: {INSTALL_HINT}
                </p>
              )}
              <Button variant="outline" size="wrap" asChild>
                <a href={qrPageLink}>
                  <QrCode className="size-4" />
                  {qrLabel}
                </a>
              </Button>
              <Button variant="outline" size="wrap" asChild>
                <a href={issueLink()} target="_blank" rel="noopener">
                  <Flag className="size-4" />
                  Report an issue
                  {NEW_TAB}
                </a>
              </Button>
              <Button variant="outline" size="wrap" asChild>
                <a href={REPO_URL} target="_blank" rel="noopener">
                  <Code className="size-4" />
                  Source code on GitHub
                  {NEW_TAB}
                </a>
              </Button>
              {EDIT_ENABLED && (
                <div className="flex items-center gap-2">
                  <Checkbox
                    id="editMode"
                    checked={editing}
                    onCheckedChange={(v) => {
                      setEditing(v === true);
                      setDrawing(null);
                    }}
                  />
                  <Label htmlFor="editMode" className="flex-1 min-h-11">
                    Edit mode
                  </Label>
                </div>
              )}
              {/* developer-only overrides */}
              {EDIT_ENABLED && (
                <>
                  <LabeledInput id="tileUrl" label="Tile URL template" value={tileUrlDraft} onChange={setTileUrlDraft} />
                  <LabeledInput id="glyphsUrl" label="Glyphs URL template" value={glyphsUrlDraft} onChange={setGlyphsUrlDraft} />
                  <Button onClick={applyStyleOverrides}>Apply</Button>
                </>
              )}
              <Button
                variant="outline"
                className="self-start"
                onClick={() => {
                  setSettingsOpen(false);
                  focusField("settingsToggle");
                }}
              >
                Close settings
              </Button>
            </section>
          )}
        </CardContent>
      </Card>
      {foodOnly ? (
        <BuildingList
          key="food"
          title="Food"
          icon={Utensils}
          defaultOpen
          expanded
          groups={FOOD_GROUPS}
          details={foodDetails}
          selected={toValue.trim()}
          dark={dark}
          wideQuery={WIDE_SCREEN}
          onPick={pickFood}
        />
      ) : (
        <BuildingList key="buildings" groups={listGroups} details={buildingStoreys} selected={toValue.trim()} dark={dark} wideQuery={WIDE_SCREEN} onPick={setToValue} />
      )}
      {mapEl}
    </>
  );
}
