import { Check, Copy, Monitor } from "lucide-react";
import { useState } from "react";

function AttachCopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  return (
    <button
      type="button"
      onClick={handleCopy}
      className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium bg-muted/50 hover:bg-accent/70 border border-border text-muted-foreground hover:text-foreground transition-colors shrink-0"
    >
      {copied ? (
        <>
          <Check className="h-3 w-3 text-emerald-400" /> Copied!
        </>
      ) : (
        <>
          <Copy className="h-3 w-3" /> Copy
        </>
      )}
    </button>
  );
}

function AttachCommandBlock({
  label,
  command,
  description,
}: {
  label: string;
  command: string;
  description?: string;
}) {
  return (
    <div className="rounded-lg border border-border bg-muted/30 overflow-hidden">
      <div className="flex items-center justify-between px-3 py-2 border-b border-border/60 bg-muted/20">
        <span className="text-xs font-medium text-muted-foreground">{label}</span>
        <AttachCopyButton text={command} />
      </div>
      <div className="px-4 py-3">
        <code className="font-mono text-sm text-foreground/90 break-all">{command}</code>
      </div>
      {description && <p className="px-4 pb-3 text-xs text-muted-foreground/60">{description}</p>}
    </div>
  );
}

export function AttachView({
  sessionId,
  sessionStatus,
}: {
  sessionId: string;
  sessionStatus?: string;
}) {
  const tmuxName = `codepiper-${sessionId}`;
  const tmuxCommand = `tmux attach-session -t ${tmuxName}`;
  const tmuxDetachCommand = `tmux detach-client -s ${tmuxName}`;
  const cliCommand = `codepiper attach ${sessionId}`;

  const isAttachable =
    sessionStatus === "STARTING" ||
    sessionStatus === "RUNNING" ||
    sessionStatus === "NEEDS_PERMISSION" ||
    sessionStatus === "NEEDS_INPUT";

  return (
    <div className="h-full overflow-auto bg-background">
      <div className="space-y-4 p-4 md:p-6 max-w-2xl">
        {/* Status banner when not attachable */}
        {!isAttachable && (
          <div className="flex items-center gap-2 rounded-lg border border-amber-500/20 bg-amber-500/[0.04] px-3 py-2.5">
            <Monitor className="h-4 w-4 text-amber-400 shrink-0" />
            <span className="text-xs text-amber-400/80">
              Session is <span className="font-semibold">{sessionStatus}</span> — these commands are
              shown for reference but the tmux session is not currently active.
            </span>
          </div>
        )}

        <div className="space-y-1.5">
          <h2 className="text-xs font-semibold text-muted-foreground/70 uppercase tracking-wider">
            Tmux (direct)
          </h2>
          <AttachCommandBlock
            label="Attach to tmux session"
            command={tmuxCommand}
            description={`Session name: ${tmuxName}`}
          />
          <AttachCommandBlock
            label="Detach tmux client safely"
            command={tmuxDetachCommand}
            description="Run from another terminal to detach without stopping the session"
          />
        </div>

        <div className="space-y-1.5">
          <h2 className="text-xs font-semibold text-muted-foreground/70 uppercase tracking-wider">
            CLI
          </h2>
          <AttachCommandBlock
            label="Attach via codepiper CLI"
            command={cliCommand}
            description="The daemon must be running. The first line says how to leave."
          />
        </div>

        <div className="rounded-lg border border-border/60 bg-muted/10 px-4 py-3 space-y-2">
          <h3 className="text-xs font-semibold text-muted-foreground/60 uppercase tracking-wider">
            Tips
          </h3>
          <ul className="space-y-1.5 text-xs text-muted-foreground/70">
            <li className="flex items-start gap-2">
              <span className="text-primary/60 mt-0.5 shrink-0 text-[8px]">●</span>
              <span>
                To detach without stopping the session, press{" "}
                <kbd className="px-1.5 py-0.5 rounded bg-muted border border-border font-mono text-[11px] text-foreground/80">
                  Ctrl+B
                </kbd>{" "}
                then{" "}
                <kbd className="px-1.5 py-0.5 rounded bg-muted border border-border font-mono text-[11px] text-foreground/80">
                  D
                </kbd>
              </span>
            </li>
            <li className="flex items-start gap-2">
              <span className="text-primary/60 mt-0.5 shrink-0 text-[8px]">●</span>
              <span>
                Typing <code className="font-mono">exit</code> (or pressing{" "}
                <kbd className="px-1.5 py-0.5 rounded bg-muted border border-border font-mono text-[11px] text-foreground/80">
                  Ctrl+D
                </kbd>
                ) stops the underlying session process.
              </span>
            </li>
            <li className="flex items-start gap-2">
              <span className="text-primary/60 mt-0.5 shrink-0 text-[8px]">●</span>
              <span>For remote access, use SSH port forwarding:</span>
            </li>
            <li className="ml-5">
              <code className="font-mono text-xs text-primary/80 bg-primary/10 px-1.5 py-0.5 rounded border border-primary/20">
                ssh user@host -t tmux attach-session -t {tmuxName}
              </code>
            </li>
          </ul>
        </div>
      </div>
    </div>
  );
}
