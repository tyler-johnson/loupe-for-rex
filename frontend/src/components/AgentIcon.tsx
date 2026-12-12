import { Terminal } from "lucide-react";

interface AgentIconProps {
  app?: string;
  className?: string;
}

function normalizeAgentKey(app?: string): string {
  const key = (app || "").trim().toLowerCase();
  if (key === "claude" || key === "claude-code" || key === "claude_code") return "claude-code";
  if (key === "antigravity" || key === "agy") return "antigravity";
  if (key === "codex" || key === "openai" || key === "openai-codex") return "codex";
  if (key === "gemini" || key === "gemini-cli") return "gemini";
  return key;
}

export function AgentIcon({ app, className = "w-4 h-4 shrink-0" }: AgentIconProps) {
  const key = normalizeAgentKey(app);

  if (key === "claude-code") {
    // Warm terracotta/coral Anthropic-style starburst
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        className={className}
      >
        <g stroke="#d97757" strokeWidth="2.1" strokeLinecap="round">
          <line x1="12" y1="2.5" x2="12" y2="21.5" />
          <line x1="2.5" y1="12" x2="21.5" y2="12" />
          <line x1="5.3" y1="5.3" x2="18.7" y2="18.7" />
          <line x1="18.7" y1="5.3" x2="5.3" y2="18.7" />
          <line x1="8.4" y1="3.4" x2="15.6" y2="20.6" strokeWidth="1.7" />
          <line x1="20.6" y1="8.4" x2="3.4" y2="15.6" strokeWidth="1.7" />
        </g>
        <circle cx="12" cy="12" r="2.2" fill="#d97757" />
      </svg>
    );
  }

  if (key === "antigravity") {
    // Stylized Antigravity A-chevron mark (adapts cleanly to dark & light themes)
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        className={`${className} text-[var(--text-heading)]`}
      >
        <path
          d="M12 3.2L4.2 20.2h3.4l2.1-4.8c.7-.6 1.5-.9 2.3-.9s1.6.3 2.3.9l2.1 4.8h3.4L12 3.2zm0 5.4l2.2 5.1c-.7-.3-1.4-.5-2.2-.5s-1.5.2-2.2.5L12 8.6z"
          fill="currentColor"
        />
      </svg>
    );
  }

  if (key === "codex") {
    // Clean OpenAI / Codex geometric interlocking hex-knot emblem
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        className={className}
      >
        <g stroke="#10a37f" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12 3.2a4.3 4.3 0 0 1 3.9 2.5l-3.9 2.25V3.2z" fill="none" />
          <circle cx="12" cy="12" r="8.2" strokeOpacity="0.3" strokeWidth="1.2" />
          <path d="M12 4.2L18.8 8.1v7.8L12 19.8 5.2 15.9V8.1L12 4.2z" />
          <path d="M12 4.2v7.8m6.8-3.9L12 12m6.8 3.9L12 12m0 7.8V12M5.2 15.9L12 12M5.2 8.1L12 12" strokeWidth="1.45" />
        </g>
        <circle cx="12" cy="12" r="2.1" fill="var(--bg-surface)" stroke="#10a37f" strokeWidth="1.6" />
      </svg>
    );
  }

  if (key === "gemini") {
    // Clean 4-point Gemini sparkle
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        aria-hidden="true"
        className={className}
      >
        <path
          d="M12 2.2c.6 5.2 4.6 9.2 9.8 9.8-5.2.6-9.2 4.6-9.8 9.8-.6-5.2-4.6-9.2-9.8-9.8 5.2-.6 9.2-4.6 9.8-9.8z"
          fill="#60a5fa"
        />
      </svg>
    );
  }

  return <Terminal className={`${className} text-[var(--text-secondary)]`} aria-hidden="true" />;
}
