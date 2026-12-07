import { openUrl } from "@tauri-apps/plugin-opener";

/** Links from an agent's answer that Squint opens: web pages and email. */
export const isOpenable = (href: string) => /^(https?|mailto):/i.test(href.trim());

/**
 * Opens a link from an agent's answer in the default browser. The app's
 * windows can't open new windows of their own, so a plain link does nothing.
 */
export async function openLink(href: string): Promise<void> {
  if (isOpenable(href)) await openUrl(href.trim());
}
