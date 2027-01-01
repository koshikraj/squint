/** The shortcuts Squint offers, in GNOME accelerator form and as people write them. */
export const SHORTCUTS = [
  { binding: "<Super><Shift>s", label: "Super + Shift + S" },
  { binding: "<Control><Alt>s", label: "Ctrl + Alt + S" },
  { binding: "<Control><Shift>space", label: "Ctrl + Shift + Space" },
];

const KEY_NAMES: Record<string, string> = {
  control: "Ctrl",
  primary: "Ctrl",
  super: "Super",
  shift: "Shift",
  alt: "Alt",
};

/** How a GNOME accelerator such as `<Super><Shift>s` is written: "Super + Shift + S". */
export function shortcutLabel(binding: string): string {
  const known = SHORTCUTS.find((s) => s.binding === binding);
  if (known) return known.label;
  const mods = [...binding.matchAll(/<([^>]+)>/g)].map((m) => KEY_NAMES[m[1].toLowerCase()] ?? m[1]);
  const key = binding.replace(/<[^>]+>/g, "");
  const shown = key.length === 1 ? key.toUpperCase() : key.charAt(0).toUpperCase() + key.slice(1);
  return [...mods, shown].filter(Boolean).join(" + ");
}
