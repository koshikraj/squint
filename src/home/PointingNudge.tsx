import { useEffect, useState } from "react";
import { pointingSetup } from "../lib/setup";
import { loadSettings, useSettings } from "../settings/settings";

/**
 * A card on Home asking to set up pointing, while Squint's GNOME Shell
 * extension isn't installed, until the person sets it up or says Not now.
 * It only shows on desktops where pointing can work.
 */
export function PointingNudge({ onSetUp }: { onSetUp: () => void }) {
  const [settings, update] = useSettings();
  const [needed, setNeeded] = useState(false);

  useEffect(() => {
    let alive = true;
    void Promise.all([pointingSetup(), loadSettings()])
      .then(([setup]) => {
        if (alive) setNeeded(setup.desktop.kind === "gnome" && setup.extension.state === "missing");
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  if (!needed || settings.hidePointingNudge) return null;

  return (
    <section className="pointing-nudge" aria-labelledby="pointing-nudge-title">
      <PointingPicture />
      <div className="pointing-nudge-text">
        <h2 id="pointing-nudge-title">Point at things, without freezing your screen</h2>
        <p>
          Pick a button, a failing test or a paragraph while your apps keep running, and the chat opens right
          beside it. It takes a minute to set up.
        </p>
        <div className="pointing-nudge-actions">
          <button type="button" className="pill-button" data-tone="primary" onClick={onSetUp}>
            Set up pointing
          </button>
          <button
            type="button"
            className="pill-button pointing-nudge-later"
            onClick={() => update((s) => ({ ...s, hidePointingNudge: true }))}
          >
            Not now
          </button>
        </div>
      </div>
    </section>
  );
}

/** A tiny window with one thing outlined and the chat bubble beside it. */
function PointingPicture() {
  return (
    <span className="pointing-picture" aria-hidden="true">
      <span className="pointing-picture-line" data-line="1" />
      <span className="pointing-picture-thing" />
      <span className="pointing-picture-line" data-line="2" />
      <span className="pointing-picture-dot" data-dot="1" />
      <span className="pointing-picture-dot" data-dot="2" />
      <span className="pointing-picture-bubble" />
    </span>
  );
}
