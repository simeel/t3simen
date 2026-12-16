import type { ReactElement, ReactNode } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { formatDateTimeTimestamp } from "~/timestampFormat";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";

/** Explains a control; a disabled one says why it is disabled. */
export function Hint({ label, children }: { label: string; children: ReactElement }) {
  if (!label) return children;
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="inline-flex" />}>{children}</TooltipTrigger>
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}

export function Stamp({ at, className }: { at: string; className?: string }) {
  const format = useClientSettings((settings) => settings.timestampFormat);
  const text = at ? formatDateTimeTimestamp(at, format) || at : "";
  if (!text) return null;
  return (
    <time dateTime={at} className={cn("shrink-0 text-muted-foreground text-xs", className)}>
      {text}
    </time>
  );
}

export function SectionTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex min-h-7 items-center gap-2">
      <h3 className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
        {children}
      </h3>
      <span className="flex-1" />
      {action}
    </div>
  );
}
