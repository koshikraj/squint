import { useEffect, useId, useState } from "react";
import "./squint.css";

export type Mood = "idle" | "thinking" | "done";

type Props = {
  size?: number;
  mood?: Mood;
  label?: string;
};

/**
 * Squint, the eye-in-a-speech-bubble mascot.
 * It squints harder and glances around while thinking, and blinks once when done.
 */
export function Squint({ size = 28, mood = "idle", label }: Props) {
  const clipId = useId();
  const [blinking, setBlinking] = useState(false);

  useEffect(() => {
    if (mood !== "done") return;
    setBlinking(true);
    const t = window.setTimeout(() => setBlinking(false), 420);
    return () => window.clearTimeout(t);
  }, [mood]);

  const state = blinking ? "blink" : mood === "thinking" ? "thinking" : "idle";

  return (
    <svg
      className="squint"
      data-state={state}
      width={size}
      height={size}
      viewBox="0 0 1024 1024"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <defs>
        <clipPath id={clipId}>
          <ellipse cx="512" cy="470" rx="232" ry="182" />
        </clipPath>
      </defs>
      <path
        className="squint-body"
        d="M512 96c235 0 424 170 424 380S747 856 512 856c-58 0-113-10-163-29l-170 82c-24 11-48-13-37-37l62-136C147 676 88 580 88 476 88 266 277 96 512 96z"
      />
      <g clipPath={`url(#${clipId})`}>
        <rect x="260" y="270" width="504" height="400" fill="#fff" />
        <g className="squint-pupil">
          <circle cx="548" cy="492" r="108" fill="#241F45" />
          <circle cx="590" cy="448" r="34" fill="#fff" />
        </g>
        <path
          className="squint-lid squint-body"
          d="M250 -60H780V402C690 360 600 344 512 346 424 344 334 360 250 402z"
        />
      </g>
      <path
        className="squint-lid squint-lid-line"
        d="M284 388C356 356 434 342 512 344c78-2 156 12 228 44"
      />
    </svg>
  );
}
