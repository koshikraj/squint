import { Main } from "./app/Main";
import { hideWindow } from "./lib/window";
import { ErrorBoundary } from "./ui/ErrorBoundary";

// Esc must close the fullscreen capture even if the page itself has broken,
// so this listener lives outside React. A working page handles Esc itself.
window.addEventListener("keydown", (e) => {
  const { mode, crashed } = document.documentElement.dataset;
  if (e.key === "Escape" && mode === "capture" && crashed !== undefined) void hideWindow();
});

export default function App() {
  return (
    <ErrorBoundary onClose={() => void hideWindow()}>
      <Main />
    </ErrorBoundary>
  );
}
