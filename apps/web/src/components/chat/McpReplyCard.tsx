import type { McpReplyPreview } from "@t3tools/shared/toolActivity";
import { T, Var } from "gt-react";

// Plain text, not markdown: the customer receives the message exactly as written.
export function McpReplyCard({ reply }: { reply: McpReplyPreview }) {
  return (
    <div className="flex flex-col gap-2 py-1 text-sm">
      <p className="text-xs font-medium text-muted-foreground">
        {reply.target?.kind === "ticket" ? (
          <T>
            Reply to ticket <Var>{reply.target.id}</Var>
          </T>
        ) : reply.target?.kind === "chat" ? (
          <T>Reply in chat</T>
        ) : (
          <T>Reply</T>
        )}
      </p>
      <p className="whitespace-pre-wrap break-words select-text leading-relaxed text-foreground">
        {reply.message}
      </p>
      {reply.notes !== undefined ? (
        <div className="border-t border-border pt-2">
          <p className="text-xs font-medium text-muted-foreground">
            <T>Notes for the approver</T>
          </p>
          <p className="whitespace-pre-wrap break-words select-text text-muted-foreground">
            {reply.notes}
          </p>
        </div>
      ) : null}
    </div>
  );
}
