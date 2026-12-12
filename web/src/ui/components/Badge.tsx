import type { ReactNode } from "react";

export function Badge(props: { tone?: "neutral" | "success" | "warning" | "danger"; children: ReactNode }) {
  return <span className={`pill pill-${props.tone ?? "neutral"}`}>{props.children}</span>;
}

