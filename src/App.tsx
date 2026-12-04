import { currentView } from "./lib/platform";
import { Overlay } from "./overlay/Overlay";
import { Settings } from "./settings/Settings";

const view = currentView();
document.documentElement.dataset.view = view;

export default function App() {
  return view === "settings" ? <Settings /> : <Overlay />;
}
