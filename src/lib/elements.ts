import { invoke } from "@tauri-apps/api/core";
import type { Rect } from "../overlay/geometry";
import { isTauri } from "./platform";

/** One thing on screen, or something that holds it. */
export type ElementLevel = {
  /** In the capture's page pixels. */
  rect: Rect;
  /** What kind of thing it is, such as "push button" or "table cell". */
  role: string;
  /** Its name or the start of its text; empty when it has neither. */
  label: string;
};

/**
 * The thing under a point: `levels[0]` is the thing itself, each next level
 * what holds it, out to its window.
 */
export type ElementHit = {
  id: number;
  app: string;
  levels: ElementLevel[];
  /**
   * The app shows nothing inside its window here, as Chrome and Electron apps
   * do while accessibility is off for them.
   */
  bare?: boolean;
};

/** A picked thing's text, sent to the agent with its snap. */
export type ElementText = { app: string; label: string; text: string };

/** Page pixels per screenshot pixel, for the browser preview's sample screen. */
export type Scale = { x: number; y: number };

/**
 * What is at `(x, y)` on the capture, or null where nothing is known. Throws
 * when things can't be found on this capture at all, such as when Squint's
 * GNOME Shell extension is off.
 */
export async function elementAt(
  captureId: string,
  x: number,
  y: number,
  scale: Scale,
): Promise<ElementHit | null> {
  if (isTauri) return invoke<ElementHit | null>("element_at", { captureId, x, y });
  return previewElementAt(x / scale.x, y / scale.y, scale);
}

/** The text of one level of a hit, as the agent will get it. */
export async function elementText(hit: ElementHit, level: number): Promise<string> {
  if (isTauri) return invoke<string>("element_text", { id: hit.id, level });
  return previewTexts.get(`${hit.id}:${level}`) ?? "";
}

/** How a level reads in a tag: its label, else its kind. */
export function levelName(level: ElementLevel): string {
  return level.label || level.role;
}

/** "1 line", "9 lines": what a resized selection's text chip says. */
export function linesLabel(text: string): string {
  const n = text.split("\n").length;
  return n === 1 ? "1 line" : `${n} lines`;
}

/**
 * The text inside `rect` of the capture (page pixels), after the person
 * resized a selection, or nothing when none can be read there.
 */
export async function areaText(captureId: string, rect: Rect, scale: Scale): Promise<ElementText | undefined> {
  const found = isTauri
    ? await invoke<{ app: string; text: string } | null>("element_text_in", {
        captureId,
        x: rect.x,
        y: rect.y,
        width: rect.w,
        height: rect.h,
      }).catch(() => null)
    : previewAreaText(rect, scale);
  if (!found || !found.text.trim()) return undefined;
  return { app: found.app, label: linesLabel(found.text), text: found.text };
}

/** A picked level's text for its snap, or nothing when it has none. */
export async function pickedText(hit: ElementHit, level: number): Promise<ElementText | undefined> {
  const text = await elementText(hit, level).catch(() => "");
  if (!text.trim()) return undefined;
  return { app: hit.app, label: levelName(hit.levels[level]), text };
}

// Browser preview: the sample screen's things, in screenshot pixels.

type Mock = { rect: [number, number, number, number]; role: string; label: string; text?: string; kids?: Mock[] };

const line = (y: number, text: string): Mock => ({
  rect: [80, y - 21, 960, 28],
  role: "text",
  label: text,
});

const PREVIEW: Array<{ app: string } & Mock> = [
  {
    app: "Firefox",
    rect: [1110, 140, 750, 620],
    role: "window",
    label: "Weekly signups — Mozilla Firefox",
    kids: [
      { rect: [1180, 152, 560, 22], role: "entry", label: "analytics.example.com/weekly" },
      {
        rect: [1110, 184, 750, 576],
        role: "document web",
        label: "Weekly signups",
        kids: [
          { rect: [1146, 208, 220, 34], role: "heading", label: "Weekly signups" },
          {
            rect: [1150, 280, 660, 440],
            role: "image",
            label: "Signups by day",
            text: "Signups by day\nMon 120\nTue 180\nWed 250\nThu 210\nFri 340\nSat 380\nSun 290",
            kids: [
              { rect: [1530, 340, 60, 340], role: "image", label: "Fri: 340 signups" },
              { rect: [1620, 300, 60, 380], role: "image", label: "Sat: 380 signups" },
            ],
          },
        ],
      },
    ],
  },
  {
    app: "Code",
    rect: [60, 80, 1000, 900],
    role: "window",
    label: "checkout.ts — Code",
    kids: [
      { rect: [60, 80, 1000, 40], role: "title bar", label: "src/checkout.ts" },
      {
        rect: [60, 120, 1000, 520],
        role: "document text",
        label: "src/checkout.ts",
        kids: [
          line(170, "export async function applyCoupon(cart, code) {"),
          line(200, "  const coupon = await findCoupon(code);"),
          line(230, "  const total = cart.items.reduce((sum, i) => sum + i.price, 0);"),
          line(260, "  return total - total * coupon.percent;"),
          line(290, "}"),
        ],
      },
      {
        rect: [60, 640, 1000, 340],
        role: "terminal",
        label: "Terminal",
        kids: [
          line(715, "$ npm test"),
          line(750, "FAIL  src/checkout.test.ts"),
          {
            rect: [80, 760, 960, 165],
            role: "section",
            label: "● applyCoupon › applies a 10% coupon",
            kids: [
              line(780, "  ● applyCoupon › applies a 10% coupon"),
              line(815, "    expect(received).toBe(expected)"),
              line(845, "    Expected: 90"),
              line(875, "    Received: -900"),
              line(915, "      at Object.<anonymous> (src/checkout.test.ts:9:28)"),
            ],
          },
        ],
      },
    ],
  },
];

let previewHits = 0;
const previewTexts = new Map<string, string>();

const covers = (m: Mock, x: number, y: number) =>
  x >= m.rect[0] && y >= m.rect[1] && x < m.rect[0] + m.rect[2] && y < m.rect[1] + m.rect[3];

const textOf = (m: Mock): string =>
  m.text ?? (m.kids?.length ? m.kids.map(textOf).join("\n") : m.label);

/** The sample screen's text inside `rect` (page pixels): every innermost thing it touches. */
function previewAreaText(rect: Rect, scale: Scale): { app: string; text: string } | null {
  const area = { x: rect.x / scale.x, y: rect.y / scale.y, w: rect.w / scale.x, h: rect.h / scale.y };
  const touches = (m: Mock) =>
    m.rect[0] < area.x + area.w && m.rect[0] + m.rect[2] > area.x && m.rect[1] < area.y + area.h && m.rect[1] + m.rect[3] > area.y;
  const win = PREVIEW.find((w) => covers(w, area.x + area.w / 2, area.y + area.h / 2));
  if (!win) return null;
  const lines: string[] = [];
  const walk = (m: Mock) => {
    if (!touches(m)) return;
    if (m.kids?.length) m.kids.forEach(walk);
    else lines.push(m.text ?? m.label);
  };
  walk(win);
  return { app: win.app, text: lines.filter((l) => l.trim()).join("\n") };
}

function previewElementAt(x: number, y: number, scale: Scale): ElementHit | null {
  const win = PREVIEW.find((w) => covers(w, x, y));
  if (!win) return null;
  const chain: Mock[] = [win];
  for (;;) {
    // The last child that covers the point is the topmost.
    const next = [...(chain[chain.length - 1].kids ?? [])].reverse().find((k) => covers(k, x, y));
    if (!next) break;
    chain.push(next);
  }
  const id = ++previewHits;
  const levels = chain.reverse().map((m, i) => {
    previewTexts.set(`${id}:${i}`, textOf(m));
    const [mx, my, mw, mh] = m.rect;
    return {
      rect: { x: mx * scale.x, y: my * scale.y, w: mw * scale.x, h: mh * scale.y },
      role: m.role,
      label: m.label,
    };
  });
  return { id, app: win.app, levels };
}
