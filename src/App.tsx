import { currentView } from "./lib/platform";

const view = currentView();
document.documentElement.dataset.view = view;

export default function App() {
  return view === "settings" ? <main>Settings</main> : <main>Overlay</main>;
}
