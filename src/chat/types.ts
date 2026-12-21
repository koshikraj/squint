export type PermissionKind =
  | "allow_once"
  | "allow_always"
  | "reject_once"
  | "reject_always";

export type PermissionChoice = {
  optionId: string;
  name: string;
  kind: PermissionKind;
};

export type ToolStatus = "pending" | "in_progress" | "completed" | "failed";

export type ChatItem =
  | {
      kind: "user";
      id: string;
      text: string;
      /** Thumbnails of the snaps sent with this message. */
      images?: string[];
      /** Where those snaps are saved, so the chat can keep them. */
      snapPaths?: string[];
    }
  | { kind: "agent"; id: string; text: string }
  | {
      kind: "tool";
      id: string;
      title: string;
      status: ToolStatus;
      toolKind?: string;
    }
  | {
      kind: "permission";
      id: string;
      title: string;
      choices: PermissionChoice[];
      /** The option the person picked, once answered. */
      answer?: string;
    }
  | { kind: "notice"; id: string; text: string; tone: "error" | "info" };

/** What the agent connection is doing right now. */
export type ChatStatus = "connecting" | "ready" | "thinking" | "error";

/** A snap waiting to be sent with the next message. */
export type SnapThumb = {
  id: string;
  src: string;
  /** The text of the thing it shows, sent with it unless dropped. */
  text?: { label: string; text: string };
};
