import { describe, expect, it } from "vitest";
import { captureKind, openingScreen, returnScreen } from "./flow";
import type { Screen } from "./screens";

const home: Screen = { name: "home" };
const live: Screen = { name: "live" };
const settings: Screen = { name: "settings", tab: "shortcut" };

describe("captureKind", () => {
  it("starts a chat when none is open", () => {
    expect(captureKind("add", "app", live, false)).toBe("new");
    expect(captureKind(null, "capture", home, false)).toBe("new");
  });

  it("follows New capture and the camera", () => {
    expect(captureKind("new", "app", live, true)).toBe("new");
    expect(captureKind("add", "app", settings, true)).toBe("add");
  });

  it("adds the shortcut's capture to a chat on screen", () => {
    expect(captureKind(null, "capture", home, true)).toBe("add");
    expect(captureKind(null, "app", live, true)).toBe("add");
    expect(captureKind(null, "bubble", home, true)).toBe("add");
  });

  it("starts a chat from the shortcut when the open chat isn't on screen", () => {
    expect(captureKind(null, "app", settings, true)).toBe("new");
    expect(captureKind(null, "hidden", live, true)).toBe("new");
  });
});

describe("returnScreen", () => {
  it("goes back to the app screen the capture came from", () => {
    expect(returnScreen("app", settings)).toEqual(settings);
  });

  it("goes to All chats instead of the chat that closed", () => {
    expect(returnScreen("app", live)).toEqual(home);
  });

  it("hides the window when it was hidden or a bubble", () => {
    expect(returnScreen("hidden", settings)).toBeNull();
    expect(returnScreen("bubble", live)).toBeNull();
  });

  it("keeps an earlier capture's way back", () => {
    expect(returnScreen("capture", home)).toBeUndefined();
  });
});

describe("openingScreen", () => {
  it("opens Settings when asked, keeping its tab", () => {
    expect(openingScreen("settings", home, false)).toEqual({ name: "settings" });
    expect(openingScreen("settings", settings, true)).toEqual(settings);
  });

  it("shows the open chat", () => {
    expect(openingScreen(null, settings, true)).toEqual(live);
  });

  it("stays where it was, but not on a chat that closed", () => {
    expect(openingScreen(null, settings, false)).toEqual(settings);
    expect(openingScreen(null, live, false)).toEqual(home);
  });
});
