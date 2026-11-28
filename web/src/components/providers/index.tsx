import type { ReactNode } from "react";
import { ConfirmProvider } from "./confirm";
import { ToastProvider } from "./toast";

export { useToast, type ToastFn, type ToastKind } from "./toast";
export { useConfirm, type ConfirmFn, type ConfirmOptions } from "./confirm";

/**
 * Everything the app's pages may ask for: toasts, the confirm dialog. There
 * is no theme to choose: the app is always dark (index.html sets
 * data-theme="dark" for good).
 */
export function Providers({ children }: { children: ReactNode }) {
  return (
    <ToastProvider>
      <ConfirmProvider>{children}</ConfirmProvider>
    </ToastProvider>
  );
}
