import type { ComponentType } from "react";
import {
  AlertIcon,
  CheckIcon,
  FileIcon,
  GlobeIcon,
  PencilIcon,
  SearchIcon,
  SparkIcon,
  TerminalIcon,
} from "../ui/icons";
import type { ToolStatus } from "./types";

const KIND_ICONS: Record<string, ComponentType<{ size?: number }>> = {
  read: FileIcon,
  edit: PencilIcon,
  delete: PencilIcon,
  move: FileIcon,
  search: SearchIcon,
  execute: TerminalIcon,
  fetch: GlobeIcon,
  think: SparkIcon,
};

type Props = { title: string; status: ToolStatus; toolKind?: string };

/** A small pill naming what the agent is doing, with its progress. */
export function ToolChip({ title, status, toolKind }: Props) {
  const KindIcon = (toolKind && KIND_ICONS[toolKind]) || SparkIcon;
  return (
    <div className="tool-chip" data-status={status}>
      <KindIcon size={15} />
      <span className="tool-chip-title">{title}</span>
      {status === "completed" && <CheckIcon size={15} className="tool-chip-done" />}
      {status === "failed" && <AlertIcon size={15} className="tool-chip-failed" />}
      {(status === "pending" || status === "in_progress") && (
        <span className="tool-chip-spinner" aria-label="Running" />
      )}
    </div>
  );
}
