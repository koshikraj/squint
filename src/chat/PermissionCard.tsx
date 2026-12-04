import type { PermissionChoice } from "./types";

type Props = {
  agentName: string;
  title: string;
  choices: PermissionChoice[];
  answer?: string;
  onAnswer: (optionId: string) => void;
};

const ORDER = ["allow_once", "allow_always", "reject_once", "reject_always"];

/** Asks before the agent runs a tool. Allow once is the primary action. */
export function PermissionCard({ agentName, title, choices, answer, onAnswer }: Props) {
  const sorted = [...choices].sort(
    (a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind),
  );
  const picked = choices.find((c) => c.optionId === answer);

  return (
    <div className="permission" data-answered={picked ? "" : undefined}>
      <p className="permission-question">
        {agentName} wants to: <strong>{title}</strong>
      </p>
      {picked ? (
        <p className="permission-answer">{picked.name}</p>
      ) : (
        <div className="permission-actions">
          {sorted.map((c) => (
            <button
              key={c.optionId}
              type="button"
              className="pill-button"
              data-tone={c.kind === "allow_once" ? "allow" : "quiet"}
              onClick={() => onAnswer(c.optionId)}
            >
              {c.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
