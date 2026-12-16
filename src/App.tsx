import { closeOverlay } from "./lib/capture";
import { currentView } from "./lib/platform";
import { Overlay } from "./overlay/Overlay";
import { SettingsWindow } from "./settings/SettingsWindow";
import { ErrorBoundary } from "./ui/ErrorBoundary";

const view = currentView();
document.documentElement.dataset.view = view;

if (view === "overlay") {
  // Esc must close the fullscreen overlay even if the page itself has broken,
  // so this listener lives outside React.
  window.addEventListener("keydown", (e) => {
    const { layout, adding } = document.documentElement.dataset;
    // As a window the chat stays open; while adding a snap, Esc goes back to it.
    if (e.key === "Escape" && layout !== "window" && adding === undefined) void closeOverlay();
  });
}

export default function App() {
  return view === "settings" ? (
    <ErrorBoundary>
      <SettingsWindow />
    </ErrorBoundary>
  ) : (
    <ErrorBoundary onClose={() => void closeOverlay()}>
      <Overlay />
    </ErrorBoundary>
  );
}
