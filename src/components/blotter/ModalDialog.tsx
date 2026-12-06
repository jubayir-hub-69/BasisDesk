'use client';

import { useCallback, useEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import styles from './blotter-modal.module.css';

const CLOSE_TIMEOUT_MS = 320;

let cachedSupportsDisplayTransition: boolean | undefined;

function canTransitionDisplay(): boolean {
  if (cachedSupportsDisplayTransition !== undefined) return cachedSupportsDisplayTransition;
  if (typeof window === 'undefined' || !document.body) return false;
  if (!window.CSS?.supports?.('transition-behavior', 'allow-discrete')) {
    cachedSupportsDisplayTransition = false;
    return false;
  }
  const probe = document.createElement('div');
  probe.style.cssText = 'transition: display 1s allow-discrete !important; display: block;';
  document.body.appendChild(probe);
  void window.getComputedStyle(probe).display;
  probe.style.display = 'none';
  cachedSupportsDisplayTransition = window.getComputedStyle(probe).display === 'block';
  probe.remove();
  return cachedSupportsDisplayTransition;
}

function supportsTopLayerExit(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(window.CSS?.supports?.('overlay', 'auto')) && canTransitionDisplay();
}

export interface ModalDialogProps {
  open: boolean;
  onClose: () => void;
  labelledBy: string;
  /** CSS width token (e.g. "580px" or "780px"). */
  maxWidth?: string;
  /** Disable backdrop / Escape dismissal while a write mutation is in flight. */
  busy?: boolean;
  children: ReactNode;
}

/**
 * Accessible native modal `<dialog>` wrapper for Paper Blotter overlays.
 * Uses `showModal()`, `closedby="any"` (+ pointer-outside fallback for Safari),
 * `overscroll-behavior: contain` scroll containment, and animated top-layer exit.
 * Does NOT add redundant `role="dialog"` or `aria-modal` because native modal
 * `<dialog>` provides them natively.
 */
export function ModalDialog({
  open,
  onClose,
  labelledBy,
  maxWidth = '580px',
  busy = false,
  children,
}: ModalDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const pressedOutsideRef = useRef(false);

  const isOutsideDialog = useCallback(
    (clientX: number, clientY: number, dialog: HTMLDialogElement): boolean => {
      const r = dialog.getBoundingClientRect();
      return clientX < r.left || clientX > r.right || clientY < r.top || clientY > r.bottom;
    },
    [],
  );

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open) {
      dialog.removeAttribute('data-closing');
      if (!dialog.open) {
        dialog.showModal();
      }
      return;
    }

    if (!dialog.open) return;

    if (supportsTopLayerExit()) {
      dialog.close();
      return;
    }

    let cancelled = false;
    dialog.setAttribute('data-closing', '');
    const animations = dialog.getAnimations({ subtree: true });
    const settled =
      animations.length > 0
        ? Promise.race([
            Promise.allSettled(animations.map((a) => a.finished)),
            new Promise((resolve) => window.setTimeout(resolve, CLOSE_TIMEOUT_MS)),
          ])
        : Promise.resolve();

    void settled.then(() => {
      if (cancelled) return;
      dialog.removeAttribute('data-closing');
      if (dialog.open) dialog.close();
    });

    return () => {
      cancelled = true;
    };
  }, [open]);

  const modalStyle = { '--modal-width': maxWidth } as CSSProperties;

  return (
    <dialog
      ref={dialogRef}
      className={styles.modal}
      style={modalStyle}
      aria-labelledby={labelledBy}
      {...({ closedby: busy ? 'none' : 'any' } as Record<string, string>)}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      onClose={() => {
        const dialog = dialogRef.current;
        if (dialog) dialog.returnValue = '';
        if (open) onClose();
      }}
      onPointerDown={(event) => {
        if (busy) {
          pressedOutsideRef.current = false;
          return;
        }
        // Only needed when closedby isn't natively supported (or to route animated exits uniformly).
        pressedOutsideRef.current = isOutsideDialog(
          event.clientX,
          event.clientY,
          event.currentTarget,
        );
      }}
      onPointerUp={(event) => {
        const shouldClose =
          !busy &&
          pressedOutsideRef.current &&
          isOutsideDialog(event.clientX, event.clientY, event.currentTarget);
        pressedOutsideRef.current = false;
        if (shouldClose) {
          onClose();
        }
      }}
    >
      {children}
    </dialog>
  );
}
