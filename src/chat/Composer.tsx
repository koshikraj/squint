import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { SendIcon, StopIcon } from "../ui/icons";

type Props = {
  busy: boolean;
  disabled?: boolean;
  placeholder: string;
  onSend: (text: string) => void;
  onStop: () => void;
};

/** Message input. Enter sends, Shift+Enter adds a line. Grows up to 5 lines. */
export function Composer({ busy, disabled, placeholder, onSend, onStop }: Props) {
  const [text, setText] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    ref.current?.focus();
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 5 * 23 + 16)}px`;
  }, [text]);

  const send = () => {
    const value = text.trim();
    if (!value || busy || disabled) return;
    onSend(value);
    setText("");
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    }
  };

  return (
    <form
      className="composer"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
    >
      <textarea
        ref={ref}
        rows={1}
        value={text}
        placeholder={placeholder}
        disabled={disabled}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKeyDown}
        aria-label="Message"
      />
      {busy ? (
        <button type="button" className="round-button" onClick={onStop} aria-label="Stop">
          <StopIcon />
        </button>
      ) : (
        <button
          type="submit"
          className="round-button"
          disabled={!text.trim() || disabled}
          aria-label="Send"
        >
          <SendIcon />
        </button>
      )}
    </form>
  );
}
