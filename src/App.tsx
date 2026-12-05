import { closeOverlay } from "./lib/capture";
import { currentView } from "./lib/platform";
import { Overlay } from "./overlay/Overlay";
import { Settings } from "./settings/Settings";
import { ErrorBoundary } from "./ui/ErrorBoundary";

const view = currentView();
document.documentElement.dataset.view = view;

if (view === "overlay") {
  // Esc must close the fullscreen overlay even if the page itself has broken,
  // so this listener lives outside React.
  window.addEventListener("keydown", (e) => {
    const asWindow = document.documentElement.dataset.layout === "window";
    if (e.key === "Escape" && !asWindow) void closeOverlay();
  });
}

export default function App() {
  return view === "settings" ? (
    <ErrorBoundary>
      <Settings />
    </ErrorBoundary>
  ) : (
    <ErrorBoundary onClose={() => void closeOverlay()}>
      <Overlay />
    </ErrorBoundary>
  );
}
