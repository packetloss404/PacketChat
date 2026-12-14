"use client";

import { ButtonHTMLAttributes, ReactNode, useEffect, useRef, useState } from "react";

type ConfirmButtonProps = {
  children: ReactNode;
  confirmLabel?: string;
  message: string;
  onConfirm: () => void | Promise<void>;
  className?: string;
  disabled?: boolean;
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children" | "className" | "disabled" | "onClick">;

/**
 * A button that asks for an inline confirmation before acting.
 *
 * Swapping the trigger for the confirm group unmounts the focused element, so
 * focus is moved explicitly: to Cancel when the group appears (the safe
 * default for a destructive action, and Enter does not confirm by accident),
 * and back to the trigger when the user cancels. The trigger's `role` (for
 * example `menuitem` inside a menu) is carried onto both confirm buttons so
 * arrow-key menu navigation keeps working.
 */
export function ConfirmButton({ children, confirmLabel = "Confirm", message, onConfirm, className = "button secondary", disabled, ...buttonProps }: ConfirmButtonProps) {
  const [confirming, setConfirming] = useState(false);
  const [running, setRunning] = useState(false);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const restoreTriggerFocus = useRef(false);

  useEffect(() => {
    if (confirming) {
      cancelRef.current?.focus();
    } else if (restoreTriggerFocus.current) {
      restoreTriggerFocus.current = false;
      triggerRef.current?.focus();
    }
  }, [confirming]);

  async function handleConfirm() {
    setRunning(true);
    try {
      await onConfirm();
      setConfirming(false);
    } finally {
      setRunning(false);
    }
  }

  function cancel() {
    restoreTriggerFocus.current = true;
    setConfirming(false);
  }

  if (confirming) {
    return (
      <span
        className="confirm-inline"
        role="group"
        aria-label={message}
        onKeyDown={(event) => {
          if (event.key === "Escape" && !running) {
            event.stopPropagation();
            cancel();
          }
        }}
      >
        <span>{message}</span>
        <button className="button button--danger" type="button" role={buttonProps.role} disabled={running} onClick={() => void handleConfirm()}>
          {running ? "Working..." : confirmLabel}
        </button>
        <button ref={cancelRef} className="button button--ghost" type="button" role={buttonProps.role} disabled={running} onClick={cancel}>
          Cancel
        </button>
      </span>
    );
  }

  return (
    <button {...buttonProps} ref={triggerRef} className={className} type="button" disabled={disabled} onClick={() => setConfirming(true)}>
      {children}
    </button>
  );
}
