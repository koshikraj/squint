import { currentView } from "./lib/platform";
import { Overlay } from "./overlay/Overlay";

const view = currentView();
document.documentElement.dataset.view = view;

export default function App() {
  return view === "settings" ? <main>Settings</main> : <Overlay />;
}
