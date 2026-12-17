import { X } from 'lucide-react';
import { type ReactNode, useEffect, useId, useRef } from 'react';

let cachedDisplayTransitionSupport: boolean | undefined;

/**
 * Probes actual discrete `display` transition support per modern-web-guidance
 * `animate-to-from-top-layer` (guards against Firefox 129+ parsing allow-discrete
 * without actually transitioning `display`).
 */
function canTransitionDisplay(): boolean {
  if (cachedDisplayTransitionSupport !== undefined) {
    return cachedDisplayTransitionSupport;
  }
  if (
    typeof window === 'undefined' ||
    typeof document === 'undefined' ||
    !window.CSS?.supports?.('transition-behavior', 'allow-discrete') ||
    !document.body
  ) {
    return false;
  }
  const probe = document.createElement('div');
  probe.style.cssText = 'transition: display 1s allow-discrete !important; display: block;';
  document.body.appendChild(probe);
  void window.getComputedStyle(probe).display;
  probe.style.display = 'none';
  cachedDisplayTransitionSupport = window.getComputedStyle(probe).display === 'block';
  probe.remove();
  return cachedDisplayTransitionSupport;
}

function supportsTopLayerExit(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  return Boolean(window.CSS?.supports?.('overlay', 'auto')) && canTransitionDisplay();
}

function isPointerOutsideDialog(event: PointerEvent, dialog: HTMLDialogElement): boolean {
  const rect = dialog.getBoundingClientRect();
  return (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  );
}

async function closeDialogSmoothly(dialog: HTMLDialogElement): Promise<void> {
  if (!dialog.open) {
    return;
  }
  if (supportsTopLayerExit()) {
    dialog.close();
    return;
  }
  if (dialog.hasAttribute('data-closing')) {
    return;
  }
  dialog.setAttribute('data-closing', '');
  const animations = typeof dialog.getAnimations === 'function' ? dialog.getAnimations({ subtree: true }) : [];
  if (animations.length > 0) {
    await Promise.race([
      Promise.allSettled(animations.map((a) => a.finished)),
      new Promise<void>((resolve) => window.setTimeout(resolve, 400)),
    ]);
  }
  if (!dialog.hasAttribute('data-closing')) {
    return;
  }
  dialog.removeAttribute('data-closing');
  if (dialog.open) {
    dialog.close();
  }
}

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  size?: 'sm' | 'md' | 'lg';
  dismissOnBackdrop?: boolean;
  footer?: ReactNode;
  children: ReactNode;
}

/**
 * Accessible native `<dialog>` modal opened with `showModal()`.
 * Uses browser top-layer rendering, native focus containment, `Esc` dismissal,
 * `closedby="any"` with pointer-boundary fallback, and CSS `overscroll-behavior` containment.
 */
export function Modal({
  open,
  onClose,
  title,
  description,
  size = 'md',
  dismissOnBackdrop = true,
  footer,
  children,
}: ModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const onCloseRef = useRef(onClose);
  const openRef = useRef(open);
  const titleId = useId();
  const descriptionId = useId();

  onCloseRef.current = onClose;
  openRef.current = open;

  // Synchronize `open` prop with native `showModal()` / animated `close()`.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    if (open) {
      dialog.removeAttribute('data-closing');
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      void closeDialogSmoothly(dialog);
    }
  }, [open]);

  // Handle native `cancel`, `close`, and light-dismiss fallback when `closedby` is unsupported.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }

    const handleCancel = (event: Event) => {
      if (!supportsTopLayerExit()) {
        event.preventDefault();
        void closeDialogSmoothly(dialog);
      }
    };

    const handleClose = () => {
      dialog.removeAttribute('data-closing');
      dialog.returnValue = '';
      if (openRef.current) {
        onCloseRef.current();
      }
    };

    dialog.addEventListener('cancel', handleCancel);
    dialog.addEventListener('close', handleClose);

    const needsLightDismissFallback =
      dismissOnBackdrop &&
      typeof HTMLDialogElement !== 'undefined' &&
      !('closedBy' in HTMLDialogElement.prototype);

    let pressedOutside = false;

    const handlePointerDown = (event: PointerEvent) => {
      if (!dialog.open) {
        return;
      }
      pressedOutside = isPointerOutsideDialog(event, dialog);
    };

    const handlePointerUp = (event: PointerEvent) => {
      if (!dialog.open) {
        return;
      }
      if (pressedOutside && isPointerOutsideDialog(event, dialog)) {
        pressedOutside = false;
        void closeDialogSmoothly(dialog);
      } else {
        pressedOutside = false;
      }
    };

    if (needsLightDismissFallback) {
      dialog.addEventListener('pointerdown', handlePointerDown);
      dialog.addEventListener('pointerup', handlePointerUp);
    }

    return () => {
      dialog.removeEventListener('cancel', handleCancel);
      dialog.removeEventListener('close', handleClose);
      if (needsLightDismissFallback) {
        dialog.removeEventListener('pointerdown', handlePointerDown);
        dialog.removeEventListener('pointerup', handlePointerUp);
      }
    };
  }, [dismissOnBackdrop]);

  const handleCloseButton = () => {
    const dialog = dialogRef.current;
    if (dialog?.open) {
      void closeDialogSmoothly(dialog);
    } else {
      onClose();
    }
  };

  // Spread newly standardized `closedby` attribute cleanly without mutating @types/react.
  const closedByAttr = {
    closedby: dismissOnBackdrop ? 'any' : 'closerequest',
  } as Record<string, string>;

  return (
    <dialog
      ref={dialogRef}
      className="modal"
      data-size={size}
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      {...closedByAttr}
    >
      <div className="modal-header">
        <div>
          <h1 id={titleId} className="modal-title">
            {title}
          </h1>
          {description ? (
            <p id={descriptionId} className="modal-description">
              {description}
            </p>
          ) : null}
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-icon"
          onClick={handleCloseButton}
          aria-label="Close dialog"
        >
          <X size={18} aria-hidden="true" />
        </button>
      </div>

      <div className="modal-body">{children}</div>

      {footer ? <div className="modal-footer">{footer}</div> : null}
    </dialog>
  );
}
