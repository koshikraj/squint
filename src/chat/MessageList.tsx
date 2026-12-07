import { Fragment, useEffect, useRef, type MouseEvent, type ReactNode } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { openLink } from "../lib/links";
import { isTauri } from "../lib/platform";
import { Squint } from "../mascot/Squint";
import { AlertIcon } from "../ui/icons";
import { PermissionCard } from "./PermissionCard";
import { ToolChip } from "./ToolChip";
import type { ChatItem, ChatStatus } from "./types";

type Props = {
  items: ChatItem[];
  status: ChatStatus;
  agentName: string;
  onAnswer: (permissionId: string, optionId: string) => void;
};

export function MessageList({ items, status, agentName, onAnswer }: Props) {
  const endRef = useRef<HTMLDivElement>(null);
  const last = items[items.length - 1];
  const lastLength = last && "text" in last ? last.text.length : 0;

  // Keep the newest message in view while the answer streams in.
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [items.length, lastLength, status]);

  const waiting =
    status === "thinking" && (!last || last.kind === "user" || last.kind === "tool");

  return (
    <div className="messages" aria-live="polite">
      {items.map((item) => {
        switch (item.kind) {
          case "user":
            return (
              <Fragment key={item.id}>
                {item.images && item.images.length > 0 && (
                  <div className="msg-snaps">
                    {item.images.map((src, i) => (
                      <img key={i} className="snap-thumb" src={src} alt={`Snap ${i + 1}`} />
                    ))}
                  </div>
                )}
                <p className="msg-user">{item.text}</p>
              </Fragment>
            );
          case "agent":
            return (
              <div key={item.id} className="msg-agent">
                <Markdown
                  remarkPlugins={[remarkGfm]}
                  components={{
                    a: ({ href, children }) => <AgentLink href={href}>{children}</AgentLink>,
                  }}
                >
                  {item.text}
                </Markdown>
              </div>
            );
          case "tool":
            return (
              <ToolChip
                key={item.id}
                title={item.title}
                status={item.status}
                toolKind={item.toolKind}
              />
            );
          case "permission":
            return (
              <PermissionCard
                key={item.id}
                agentName={agentName}
                title={item.title}
                choices={item.choices}
                answer={item.answer}
                onAnswer={(optionId) => onAnswer(item.id, optionId)}
              />
            );
          case "notice":
            return (
              <p key={item.id} className="msg-notice" data-tone={item.tone}>
                {item.tone === "error" && <AlertIcon size={16} />}
                {item.text}
              </p>
            );
        }
      })}
      {waiting && (
        <div className="msg-thinking">
          <Squint size={22} mood="thinking" />
          <span>Squinting at it…</span>
        </div>
      )}
      <div ref={endRef} />
    </div>
  );
}

/**
 * A link in an agent's answer. In the app it opens in the default browser,
 * since the chat window can't open windows of its own; a browser preview
 * opens it in a new tab as usual.
 */
function AgentLink({ href, children }: { href?: string; children?: ReactNode }) {
  const open = (e: MouseEvent<HTMLAnchorElement>) => {
    if (!isTauri) return;
    e.preventDefault();
    if (href) void openLink(href).catch((err) => console.error(`Couldn't open ${href}`, err));
  };
  return (
    <a href={href} target="_blank" rel="noreferrer" title={href} onClick={open}>
      {children}
    </a>
  );
}
