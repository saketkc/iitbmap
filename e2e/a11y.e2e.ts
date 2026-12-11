import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

// axe in each state, keyboard-only tasks, focus and spoken text; a manual VoiceOver pass is still needed

const WCAG = ["wcag2a", "wcag2aa", "wcag2aaa", "wcag21a", "wcag21aa", "wcag21aaa", "wcag22aa"];
const HOSTEL_1 = { latitude: 19.136674, longitude: 72.913942 };
const OFF_CAMPUS = { latitude: 18.9398, longitude: 72.8355 }; // CSMT station
const ROUTE_URL = "/b/gymkhana/?from=Hostel+1&to=Gymkhana&profile=walk";
const ROUTE_SPOKEN = /^\d+ routes? from .+ to Gymkhana\. Route 1: [\d.]+ k?m, about \d+ min walking$/;

async function expectNoViolations(page: Page) {
  // mid fade-in, axe reports a false contrast failure; the location dot's pulse is infinite
  await page.evaluate(() =>
    Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished.catch(() => {}))),
  );
  const { violations } = await new AxeBuilder({ page }).withTags(WCAG).analyze();
  const report = violations.map((v) => `${v.id} (${v.impact}): ${v.help}\n  ${v.nodes.map((n) => n.target.join(" ")).join("\n  ")}`);
  expect(report, report.join("\n")).toEqual([]);
}

const panel = (page: Page) => page.locator("[data-mode]");
// the one always-mounted announcer in the panel
const spoken = (page: Page) => page.locator("#announcer");
/** Waits for a route; on a phone the panel folds to one line, so open it again. */
async function showRoute(page: Page) {
  await expect(panel(page)).toHaveAttribute("data-mode", /^route(-folded)?$/);
  if ((await panel(page).getAttribute("data-mode")) === "route-folded") await page.locator("#foldedLine").click();
  await expect(panel(page)).toHaveAttribute("data-mode", "route");
}
/** The route's step-by-step disclosure. */
const stepList = (page: Page) => page.locator("details", { has: page.getByText("Step-by-step", { exact: true }) });
const GATE_ROUTE_URL = "/b/gymkhana/?from=Main+Gate+(Gate+2)&to=Gymkhana&profile=walk";
const focusedId = (page: Page) => page.evaluate(() => document.activeElement?.id);

/** Moves focus with Tab until it reaches the control, as a keyboard user would; fails if it never does. */
async function tabTo(page: Page, name: string) {
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press("Tab");
    const label = await page.evaluate(() => {
      const e = document.activeElement as HTMLElement | null;
      return (e?.getAttribute("aria-label") ?? e?.textContent ?? "").trim();
    });
    if (label === name) return;
  }
  throw new Error(`Tab never reached "${name}"`);
}

for (const colorScheme of ["light", "dark"] as const) {
  test.describe(`${colorScheme} theme`, () => {
    test.use({ colorScheme });

    test("start page has no WCAG violations", async ({ page }) => {
      await page.goto("/");
      await expect(page.getByRole("combobox", { name: "Search buildings or rooms" })).toBeVisible();
      await expectNoViolations(page);
    });

    test("a shown route, its steps and settings have no WCAG violations", async ({ page }) => {
      await page.goto(ROUTE_URL);
      await showRoute(page);
      await expectNoViolations(page);
      await stepList(page).locator("summary").click();
      await expectNoViolations(page);
      await page.getByRole("button", { name: "Settings" }).click();
      await expectNoViolations(page);
    });

    for (const path of ["/reach/", "/qr/"]) {
      test(`${path} has no WCAG violations`, async ({ page }) => {
        await page.goto(path);
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        await expectNoViolations(page);
      });
    }
  });
}

test("search, directions and route by keyboard alone, with results spoken", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("#toInput")).toBeVisible();

  await page.keyboard.press("Control+k");
  await expect.poll(() => focusedId(page)).toBe("toInput"); // focus moves on the next frame
  await page.keyboard.type("Gymkhana");

  // the combobox must point at a listbox and an option that exist, or nothing is read while arrowing
  const to = page.locator("#toInput");
  await expect(to).toHaveAttribute("aria-expanded", "true");
  await expect(page.locator(`#${await to.getAttribute("aria-controls")}`)).toHaveRole("listbox");
  await page.keyboard.press("ArrowDown");
  const active = page.locator(`#${await to.getAttribute("aria-activedescendant")}`);
  await expect(active).toHaveRole("option");
  await expect(active).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("option", { selected: true })).toHaveCount(1);
  await expectNoViolations(page);

  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await expect(to).toHaveValue("Gymkhana");
  await expect(panel(page)).toHaveAttribute("data-mode", "place");

  // the Directions button unmounts; focus must land on From, not fall to <body>
  await tabTo(page, "Directions");
  await page.keyboard.press("Enter");
  await expect.poll(() => focusedId(page)).toBe("fromInput");
  await expect(page.getByRole("combobox", { name: "From" })).toBeFocused();
  await expect(page.getByRole("combobox", { name: "To" })).toHaveValue("Gymkhana");

  await page.keyboard.type("Hostel 1");
  await page.keyboard.press("Enter");
  await expect(panel(page)).toHaveAttribute("data-mode", "route");
  await expect(spoken(page)).toHaveText(ROUTE_SPOKEN);
  await expect(spoken(page)).toHaveText(/ from Hostel 1 to Gymkhana\. /);

  // the steps are the route for someone who can't see the map
  await tabTo(page, "Step-by-step");
  await page.keyboard.press("Enter");
  const steps = stepList(page).getByRole("listitem");
  await expect(steps.last()).toBeVisible();
  expect(await steps.count()).toBeGreaterThan(1);
  // each step is a button read as instruction plus distance
  await expect(steps.first().getByRole("button")).toHaveAccessibleName(/^(Head|Turn|Continue|Keep)\b.* [\d.]+ k?m$/);
  await expect(steps.last().getByRole("button")).toHaveAccessibleName(/^Arrive at Gymkhana/);

  await page.getByRole("button", { name: "Close directions" }).focus();
  await page.keyboard.press("Enter");
  await expect.poll(() => focusedId(page)).toBe("toInput");
});

test.describe("QR code scan", () => {
  test.describe("with location on campus", () => {
    test.use({ permissions: ["geolocation"], geolocation: HOSTEL_1 });
    test("routes from my location and speaks the first turn", async ({ page }) => {
      await page.goto("/b/gymkhana/?directions");
      await showRoute(page);
      await expect(page.getByRole("combobox", { name: "From" })).toHaveValue("My current location");
      // live guidance starts with how far, which way the path is and the first step
      await expect(spoken(page)).toHaveText(/^[\d.]+ k?m, about \d+ min walking to Gymkhana\. (The path is \d+ m to the \w+\. )?Head \w+/);
      await expectNoViolations(page);
    });
  });

  test("without location access, routes from the Main Gate and says so", async ({ page }) => {
    // no geolocation permission granted: the browser denies
    await page.goto("/b/gymkhana/?directions");
    await showRoute(page);
    await expect(page.getByRole("combobox", { name: "From" })).toHaveValue("Main Gate (Gate 2)");
    await expect(spoken(page)).toHaveText(/^Your location isn't available, so directions start from Main Gate \(Gate 2\)\. \d+ routes? from Main Gate \(Gate 2\) to Gymkhana\. Route 1: /);
  });

  test.describe("with the phone held up", () => {
    test.use({ permissions: ["geolocation"], geolocation: HOSTEL_1 });
    test("turns the first step toward where the phone points", async ({ page }) => {
      // a phone held up, top pointing west, from before the page loads (a compass reading lags the GPS fix)
      await page.addInitScript(() => {
        const send = () => {
          for (const type of ["deviceorientationabsolute", "deviceorientation"])
            window.dispatchEvent(new DeviceOrientationEvent(type, { alpha: 90, beta: 20, gamma: 0, absolute: true }));
        };
        setInterval(send, 100);
      });
      await page.goto("/b/gymkhana/?directions");
      await expect(spoken(page)).toHaveText(/Head \w+[^.]*, (straight ahead|to your (left|right)|behind you)\./);
    });
  });

  test.describe("off campus", () => {
    test.use({ permissions: ["geolocation"], geolocation: OFF_CAMPUS });
    test("says the user is outside and offers the Main Gate by keyboard", async ({ page }) => {
      await page.goto("/b/gymkhana/?directions");
      await expect(spoken(page)).toHaveText(/^You're outside IIT Bombay, so directions can't start from where you are\. Use the button Start from Main Gate \(Gate 2\)\.$/);
      await page.getByRole("button", { name: "Start from Main Gate (Gate 2)" }).focus();
      await page.keyboard.press("Enter");
      await expect(panel(page)).toHaveAttribute("data-mode", /^route(-folded)?$/);
      await expect(spoken(page)).toHaveText(ROUTE_SPOKEN);
      // the pressed button is gone; focus stays in the panel, not back at the page's top
      await expect.poll(() => focusedId(page)).toMatch(/^(foldedLine|panelTitle)$/);
    });
  });
});

test("reach page share buttons sit beside headings and summaries, not inside them", async ({ page }) => {
  await page.goto("/reach/");
  await expect(page.locator(".share-link").first()).toBeAttached();
  await expect(page.locator("summary button, summary a, h2 button")).toHaveCount(0);
  // each share button still names what it shares
  for (const b of await page.locator(".share-link").all()) await expect(b).toHaveAccessibleName(/^Share a link to \S/);
});

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
type Fix = { latitude: number; longitude: number };

/** Plans a walk with the app's own routing in the page, since Node can't load the bundled JSON. */
async function planWalk(page: Page, from: Fix, to: string): Promise<{ stops: { at: Fix; says: string }[]; back: Fix; turnText: string; end: Fix }> {
  return page.evaluate(
    async ({ root, from, to }) => {
      const src = await import(/* @vite-ignore */ `/@fs${root}/src/index.ts`);
      const { resolvePlace } = await import(/* @vite-ignore */ `/@fs${root}/demo/src/lib/places.ts`);
      const g = await import(/* @vite-ignore */ `/@fs${root}/demo/src/lib/guidance.ts`);
      const [route] = src.findRoutes([from.longitude, from.latitude], resolvePlace(to), "walk", 3);
      const steps = g.withLandmarks(src.routeSteps(route, to), src.IITB_BUILDINGS.features);
      const c: [number, number][] = route.coordinates;
      const flat = g.flatFrom(c[0]);
      const lens = c.slice(1).map((p, i) => Math.hypot(...(flat(p) as [number, number]).map((v, k) => v - flat(c[i])[k])));
      const drawn = lens.reduce((a, b) => a + b, 0);
      // the fix that many route metres from the start
      const at = (along: number) => {
        let m = (along * drawn) / route.distanceMeters;
        for (let i = 0; i < lens.length; i++) {
          if (m <= lens[i]) {
            const t = lens[i] ? m / lens[i] : 0;
            return { longitude: c[i][0] + t * (c[i + 1][0] - c[i][0]), latitude: c[i][1] + t * (c[i + 1][1] - c[i][1]) };
          }
          m -= lens[i];
        }
        return { longitude: c.at(-1)![0], latitude: c.at(-1)![1] };
      };
      let start = 0, turn = -1;
      for (let i = 1; i < steps.length - 1 && turn < 0; i++) {
        start += steps[i - 1].distanceMeters;
        if (steps[i - 1].distanceMeters >= 80) turn = i;
      }
      if (turn < 0) throw new Error("no turn 80 m or more from the one before");
      const stops = [40, 5].map((before) => {
        const fix = at(start - before);
        return { at: fix, says: g.guidanceCue(g.nextTurn(steps, g.routeProgress(route, [fix.longitude, fix.latitude]).along), {}).text };
      });
      const end = c.at(-2)!;
      return { stops, back: at(start - 20), turnText: steps[turn].text, end: { longitude: end[0], latitude: end[1] } };
    },
    { root: process.cwd(), from, to },
  );
}

test.describe("walking with live guidance", () => {
  test.use({ permissions: ["geolocation"], geolocation: HOSTEL_1 });
  test("says each turn as it nears, and the arrival, in words a blind walker can follow", async ({ page, context }) => {
    await page.goto("/b/gymkhana/?directions");
    await expect(spoken(page)).toHaveText(/Head \w+/);
    const walk = await planWalk(page, HOSTEL_1, "Gymkhana");
    const lower = walk.turnText[0].toLowerCase() + walk.turnText.slice(1);
    // 40 m out: "In 40 m, turn left onto ..."; 5 m out: "Turn left onto ... now"
    expect(walk.stops[0].says).toMatch(new RegExp(`^In \\d+ m, ${escapeRe(lower)}`));
    expect(walk.stops[1].says).toMatch(new RegExp(`^${escapeRe(walk.turnText)} now`));
    for (const stop of walk.stops) {
      await context.setGeolocation(stop.at);
      await expect(spoken(page)).toHaveText(stop.says);
    }
    // GPS wobbling 15 m back over the "now" line says nothing again
    await context.setGeolocation(walk.back);
    await page.waitForTimeout(1000);
    await expect(spoken(page)).toHaveText(walk.stops[1].says);
    // the end of the road: arrived, with the side the door is on
    await context.setGeolocation(walk.end);
    await expect(spoken(page)).toHaveText(/^You've arrived at Gymkhana/);
  });
});

test("suggestions sit right after the field, where a phone screen reader swipes next", async ({ page }) => {
  await page.goto("/");
  await page.locator("#toInput").fill("Hostel");
  const list = page.getByRole("listbox", { name: "Search buildings or rooms suggestions" });
  await expect(list).toBeVisible();
  expect(await page.locator("#toInput").evaluate((input) => input.nextElementSibling?.getAttribute("role"))).toBe("listbox");
  await expect(page.locator(".sr-only[role=status]", { hasText: /^\d+ suggestions$/ })).toHaveCount(1);
  // a tap on an option picks it
  await list.getByRole("option").first().click();
  await expect(list).toBeHidden();
});

test("if directions fail to download, says so and offers a reload", async ({ page }) => {
  // the dev server also loads routing via src/index.ts's re-export, which the build splits out
  await page.route(/\/src\/index\.ts/, async (r) => {
    const res = await r.fetch();
    await r.fulfill({ response: res, body: (await res.text()).replace(/^export \{[^}]*\} from "[^"]*routing\.ts[^"]*";?$/m, "") });
  });
  await page.route(/\/src\/routing\.ts/, (r) => r.abort());
  await page.goto(ROUTE_URL);
  await expect(page.getByRole("alert")).toContainText("Directions didn't load.");
  await expect(page.getByRole("button", { name: "Reload" })).toBeVisible();
});

test("routes and steps work without the map", async ({ page }) => {
  // the map library never arrives, as on a phone without WebGL
  await page.route(/maplibre-gl\.js/, (r) => r.abort());
  await page.goto(ROUTE_URL);
  await expect(page.getByText("The map can't be shown on this device.")).toBeVisible();
  await expect(spoken(page)).toHaveText(ROUTE_SPOKEN);
  await stepList(page).locator("summary").click();
  await expect(stepList(page).getByRole("button").last()).toHaveAccessibleName(/^Arrive at Gymkhana/);
});

test.describe("sharing a route", () => {
  test.use({ permissions: ["clipboard-read", "clipboard-write"] });
  test("says Link copied, then doesn't read the route out again", async ({ page }, info) => {
    test.skip(info.project.name === "phone", "a phone shares through its share sheet");
    await page.goto(ROUTE_URL);
    await expect(spoken(page)).toHaveText(ROUTE_SPOKEN);
    await page.getByRole("button", { name: "Share" }).click();
    await expect(spoken(page)).toHaveText("Link copied");
    // the route summary was already said; bringing it back would sound like news
    await page.waitForTimeout(2500);
    await expect(spoken(page)).toHaveText("");
  });
});

test("settings close with their own button, and focus goes back to the toggle", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.locator("#settingsTitle")).toBeFocused();
  await page.getByRole("button", { name: "Close settings" }).click();
  await expect(page.locator("#settings")).toHaveCount(0);
  await expect(page.locator("#settingsToggle")).toBeFocused();
});

test.describe("on a phone", () => {
  test.skip(({ isMobile }) => !isMobile, "the panel folds only on phones");
  test.use({ permissions: ["geolocation"], geolocation: HOSTEL_1 });

  test("focus survives the panel folding under it", async ({ page }) => {
    await page.goto(GATE_ROUTE_URL);
    await showRoute(page);
    await expect.poll(() => focusedId(page)).toBe("panelTitle"); // unfolding lands on the title, not a field
    await page.getByRole("button", { name: "Use my current location" }).focus();
    await page.keyboard.press("Enter");
    // the route from here folds the panel and unmounts the button
    await expect(panel(page)).toHaveAttribute("data-mode", "route-folded");
    await expect.poll(() => focusedId(page)).toBe("foldedLine");
    await expect(page.locator("#foldedLine")).toHaveAccessibleName(/^Your location to Gymkhana/);
  });

  test("a step chosen without a tap leaves the list open", async ({ page }) => {
    await page.goto(ROUTE_URL);
    await showRoute(page);
    await stepList(page).locator("summary").click();
    const first = stepList(page).getByRole("button").first();
    await first.focus();
    await page.keyboard.press("Enter");
    await expect(first).toBeVisible();
    await expect(first).toBeFocused();
  });
});

/** Controls smaller than 44×44 CSS px (WCAG 2.5.5, AAA). A link inside a sentence is exempt; a checkbox's label is its target. */
function smallTargets(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const sel = 'button, a[href], input:not([type=hidden]), select, textarea, summary, [role="option"], [role="checkbox"], [role="radio"], [tabindex]:not([tabindex="-1"])';
    const out: string[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLElement>(sel))) {
      let box = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      if (!box.width || !box.height || style.visibility === "hidden" || el.closest("[inert], [aria-hidden=true]")) continue;
      if (el.tagName === "A" && style.display === "inline") continue;
      const label = el.id && document.querySelector(`label[for="${el.id}"]`);
      if (label) box = label.getBoundingClientRect();
      if (box.width < 43.5 || box.height < 43.5) {
        out.push(`${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""} "${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 40)}" ${Math.round(box.width)}×${Math.round(box.height)}`);
      }
    }
    return out;
  });
}

test("the map's credits button sits fully on screen, and open, clear of the Buildings button", async ({ page }) => {
  await page.goto("/");
  const button = page.locator(".maplibregl-ctrl-attrib-button");
  await expect(button).toBeVisible();
  const vh = page.viewportSize()!.height;
  // MapLibre's credits box defaults to 20 px tall; the 44 px button must fit inside it, on screen
  expect((await button.boundingBox())!.y + 44).toBeLessThanOrEqual(vh);
  await button.click();
  const credits = (await page.locator(".maplibregl-ctrl-attrib").boundingBox())!;
  const buildings = (await page.getByRole("button", { name: "Buildings", exact: true }).boundingBox())!;
  const overlaps = credits.x < buildings.x + buildings.width && buildings.x < credits.x + credits.width && credits.y < buildings.y + buildings.height && buildings.y < credits.y + credits.height;
  expect(overlaps).toBe(false);
});

test("links to the source on GitHub from the map's credits, Settings and both static pages", async ({ page }) => {
  const repo = "https://github.com/saketkc/iitbmap";
  await page.goto("/");
  // the app closes the credits as the map loads; open them once they're closed
  const credits = page.locator(".maplibregl-ctrl-attrib");
  const source = page.getByRole("link", { name: "Source on GitHub" });
  await expect(async () => {
    if (!(await credits.evaluate((d) => (d as HTMLDetailsElement).open))) await credits.locator("summary").click();
    // checked in the loop: on a slow runner the app's close can land after the open
    await expect(source).toHaveAttribute("href", repo, { timeout: 500 });
  }).toPass();
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.getByRole("link", { name: "Source code on GitHub (opens in a new tab)" })).toHaveAttribute("href", repo);
  for (const path of ["/reach/", "/qr/"]) {
    await page.goto(path);
    await expect(page.getByRole("contentinfo").getByRole("link", { name: "Source code on GitHub" })).toHaveAttribute("href", repo);
  }
});

test("every link that opens a new tab says so (WCAG 3.2.5)", async ({ page }) => {
  // links opening a tab whose name doesn't say it, including MapLibre's own credits
  const silent = () =>
    page.locator('a[target="_blank"]').evaluateAll((links) =>
      links.filter((a) => !/new tab/.test(a.getAttribute("aria-label") ?? a.textContent ?? "")).map((a) => a.outerHTML.slice(0, 120)),
    );
  await page.goto(GATE_ROUTE_URL);
  await showRoute(page);
  await page.locator(".maplibregl-ctrl-attrib").evaluate((d) => ((d as HTMLDetailsElement).open = true));
  await page.getByRole("button", { name: "Settings" }).click();
  expect(await silent()).toEqual([]);
  await page.goto("/?embed");
  await expect(page.getByRole("link", { name: /Open IIT Bombay Campus Map/ })).toBeVisible();
  expect(await silent()).toEqual([]);
  for (const path of ["/reach/", "/qr/"]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    expect(await silent()).toEqual([]);
  }
});

/** Waits for a new #announcer span, so repeated words count. */
async function nextSaid(page: Page, act: () => Promise<void>): Promise<string> {
  // untimed; a timeout on a slow runner misses the old span
  const old = await page.evaluateHandle(() => document.querySelector("#announcer span"));
  await act();
  await page.waitForFunction((was) => {
    const now = document.querySelector("#announcer span");
    return !!now && now !== was;
  }, old);
  return (await spoken(page).textContent()) ?? "";
}

test("the map works from the keyboard: Enter picks the place under the crosshair, and moves are said (WCAG 2.1.1, 4.1.3)", async ({ page }) => {
  await page.goto("/b/gymkhana/");
  await expect(panel(page)).toHaveAttribute("data-mode", /^place/);
  await page.evaluate(() => new Promise((done) => setTimeout(done, 1500))); // tiles drawn
  const canvas = page.getByRole("application", { name: "Campus map" });
  await expect(canvas).toHaveAttribute("aria-describedby", "mapKeys");
  // starts on the page's place
  let said = await nextSaid(page, () => tabTo(page, "Campus map"));
  expect(said).toBe("Crosshair on Gymkhana. Press Enter to pick it.");
  expect(await nextSaid(page, () => page.keyboard.press("Enter"))).toBe("Gymkhana is already picked.");
  // a screen reader's activate (detail 0) lands at the canvas centre; it acts at the crosshair
  const atClick = async () => void (await canvas.evaluate((c) => c.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 0 }))));
  expect(await nextSaid(page, atClick)).toBe("Gymkhana is already picked.");
  await expect(page.locator("#mapHint")).toBeVisible();
  let name = "";
  for (const key of ["ArrowLeft", "ArrowUp", "ArrowRight", "ArrowRight", "ArrowDown", "ArrowDown", "ArrowLeft", "ArrowLeft", "ArrowUp", "ArrowUp"]) {
    const m = said.match(/^Crosshair on (.+)\. Press Enter to pick it\.$/);
    if (m && m[1] !== "Gymkhana") {
      name = m[1];
      break;
    }
    said = await nextSaid(page, () => page.keyboard.press(key));
  }
  expect(name, "no named place came under the crosshair").not.toBe("");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("img", { name: new RegExp(`^Destination: ${escapeRe(name)}\\b`) })).toBeVisible();
  await expect(canvas).toBeFocused();
  await expect(spoken(page)).toHaveText(`${name} selected`);
  // straight after the pick: the note waits for the pick to be read
  expect(await nextSaid(page, () => page.keyboard.press("-"))).toMatch(/^Zoomed out\. The map shows about [\d.]+ k?m across\./);
  await tabTo(page, "Zoom in");
  expect(await nextSaid(page, () => page.keyboard.press("Enter"))).toMatch(/^Zoomed in\. The map shows about [\d.]+ k?m across\.$/);
});

test("an embedded map has a visible focus ring, application role, and says its zooms (WCAG 2.4.7, 4.1.3)", async ({ page }) => {
  await page.goto("/?embed");
  await page.getByRole("button", { name: "Zoom in" }).waitFor();
  const canvas = page.getByRole("application", { name: "Campus map" });
  await expect(canvas).toHaveAttribute("aria-describedby", "mapKeys");
  await tabTo(page, "Campus map");
  const rings = await page.evaluate(() => {
    const cc = document.querySelector(".maplibregl-canvas-container")!;
    return {
      before: getComputedStyle(cc, "::before").content,
      after: getComputedStyle(cc, "::after").content,
    };
  });
  expect(rings.before).not.toBe("none");
  expect(rings.after).toBe("none");
  await tabTo(page, "Zoom in");
  expect(await nextSaid(page, () => page.keyboard.press("Enter"))).toMatch(/^Zoomed in\. The map shows about [\d.]+ k?m across\.$/);
});

test("closing a food popup by keyboard returns focus to the map canvas (WCAG 2.4.3)", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Zoom in" }).waitFor();
  const canvas = page.getByRole("application", { name: "Campus map" });
  await page.getByRole("button", { name: "Food", exact: true }).click();
  await page.locator("#building-list ul button").first().click();
  const close = page.locator(".maplibregl-popup-close-button");
  await expect(close).toBeVisible();
  await close.focus();
  await page.keyboard.press("Enter");
  await expect(close).toHaveCount(0);
  await expect(canvas).toBeFocused();

  // Escape from inside the popup returns focus to the map too
  if (!(await page.locator("#building-list").isVisible())) await page.getByRole("button", { name: "Food", exact: true }).last().click();
  await page.locator("#building-list ul button").first().click();
  await expect(close).toBeVisible();
  await close.focus();
  await page.keyboard.press("Escape");
  await expect(close).toHaveCount(0);
  await expect(canvas).toBeFocused();
});

test("hiding Food in Settings keeps hidden food places off the keyboard crosshair", async ({ page }) => {
  await page.goto("/b/amul-parlour/");
  await expect(panel(page)).toHaveAttribute("data-mode", /^place/);
  await page.getByRole("button", { name: "Zoom in" }).waitFor();
  await page.evaluate(() => new Promise((done) => setTimeout(done, 1500)));
  if ((await panel(page).getAttribute("data-mode")) === "place-folded") await page.locator("#foldedLine").click();
  await page.getByRole("button", { name: "Settings" }).click();
  await page.locator('[aria-labelledby="show-label"] button', { hasText: "Food" }).click();
  await page.getByRole("button", { name: "Close settings" }).click();
  const said = await nextSaid(page, () => tabTo(page, "Campus map"));
  expect(said).toBe("Crosshair on no named place. Press Enter to drop a pin here.");
});

test("zooming says when it can go no further, clears before repeating, and keeps focus when Zoom in switches off (WCAG 4.1.3, 2.4.3)", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Zoom out" }).waitFor();
  await tabTo(page, "Zoom out");
  let said = "";
  for (let i = 0; i < 8 && !said.startsWith("Can't zoom out"); i++) said = await nextSaid(page, () => page.keyboard.press("Enter"));
  // maxBounds stops zoom-out before minZoom, so MapLibre leaves the button on
  expect(said).toMatch(/^Can't zoom out any further\. The map shows about [\d.]+ k?m across\.$/);
  // pressing Zoom out again clears #announcer first so VoiceOver doesn't deduplicate identical text
  await page.evaluate(() => {
    const el = document.querySelector("#announcer")!;
    (window as unknown as { __seenEmpty: boolean }).__seenEmpty = false;
    new MutationObserver(() => {
      if (!el.textContent) (window as unknown as { __seenEmpty: boolean }).__seenEmpty = true;
    }).observe(el, { childList: true, subtree: true, characterData: true });
  });
  expect(await nextSaid(page, () => page.keyboard.press("Enter"))).toBe(said);
  expect(await page.evaluate(() => (window as unknown as { __seenEmpty: boolean }).__seenEmpty)).toBe(true);
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByRole("button", { name: "Zoom in" })).toBeFocused();
  for (let i = 0; i < 12 && !/as close as it goes/.test(said); i++) said = await nextSaid(page, () => page.keyboard.press("Enter"));
  expect(said).toMatch(/^Zoomed in, as close as it goes\./);
  // MapLibre disables the focused button there
  await expect(page.getByRole("button", { name: "Zoom out" })).toBeFocused();
});

test("map buttons under the open panel are hidden, so focus never lands on them unseen (WCAG 2.4.11)", async ({ page }, info) => {
  test.skip(info.project.name !== "phone", "the desktop panel sits beside the map's buttons");
  await page.goto(GATE_ROUTE_URL);
  await showRoute(page);
  await page.getByRole("button", { name: "Settings" }).click();
  const zoomIn = page.getByRole("button", { name: "Zoom in" });
  // Settings makes the panel tall enough to cover them
  await expect(zoomIn).toBeHidden();
  await page.getByRole("button", { name: "Close settings" }).click();
  await page.locator("#foldedLine, #panelTitle").first().waitFor();
  await page.evaluate(() => (document.querySelector("[data-mode]") as HTMLElement).style.setProperty("max-height", "200px"));
  await expect(zoomIn).toBeVisible();
});

test("at 200% text the folded route line wraps, losing neither the places nor the distance (WCAG 1.4.4)", async ({ page }, info) => {
  test.skip(info.project.name !== "phone", "the panel folds on phones");
  await page.goto(GATE_ROUTE_URL);
  await expect(panel(page)).toHaveAttribute("data-mode", "route-folded");
  await page.addStyleTag({ content: "html { font-size: 200% !important }" });
  const line = page.locator("#foldedLine");
  await expect(line).toContainText("Main Gate (Gate 2)");
  const fit = await line.evaluate((b) => ({
    // nothing cut off
    clipped: Array.from(b.querySelectorAll("span:not(.sr-only)")).some((s) => s.scrollWidth > s.clientWidth + 1),
    // the line takes the row, and the button beside it drops below
    share: b.getBoundingClientRect().width / b.closest("[data-mode]")!.getBoundingClientRect().width,
  }));
  expect(fit.clipped).toBe(false);
  expect(fit.share).toBeGreaterThan(0.8);
});

test("every control is at least 44 by 44 pixels (AAA)", async ({ page }) => {
  const check = async () => expect(await smallTargets(page)).toEqual([]);
  await page.goto("/");
  await expect(page.locator("#toInput")).toBeVisible();
  await check();
  await page.locator("#toInput").fill("Hostel");
  await check();
  await page.goto(GATE_ROUTE_URL);
  await showRoute(page);
  await stepList(page).locator("summary").click();
  await page.getByRole("button", { name: "Settings" }).click();
  await check();
  await page.goto("/b/gymkhana/");
  await page.getByRole("button", { name: /^Buildings$/ }).click();
  await check();
  for (const path of ["/reach/", "/qr/"]) {
    await page.goto(path);
    await check();
  }
});
