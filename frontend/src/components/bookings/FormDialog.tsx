import type { FormEvent, ReactNode } from "react";
import * as AlertDialog from "@radix-ui/react-alert-dialog";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";

/** A dialog holding a small form; stays open while the request runs and on error. */
export function FormDialog({
  trigger,
  title,
  description,
  open,
  onOpenChange,
  onSubmit,
  submitLabel,
  busy,
  canSubmit = true,
  error,
  children,
}: {
  trigger: ReactNode;
  title: string;
  description?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: () => void;
  submitLabel: string;
  busy: boolean;
  canSubmit?: boolean;
  error?: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (canSubmit && !busy) onSubmit();
  };
  return (
    <AlertDialog.Root open={open} onOpenChange={onOpenChange}>
      <AlertDialog.Trigger asChild>{trigger}</AlertDialog.Trigger>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="dialog-overlay" />
        <AlertDialog.Content className="dialog-panel">
          <AlertDialog.Title className="text-xl font-bold">{title}</AlertDialog.Title>
          {description && (
            <AlertDialog.Description className="muted">{description}</AlertDialog.Description>
          )}
          <form className="form-stack mt-4" onSubmit={submit} noValidate>
            {children}
            {error && (
              <p className="form-alert" role="alert">
                {error}
              </p>
            )}
            <div className="mt-5 flex flex-wrap justify-end gap-2">
              <AlertDialog.Cancel asChild>
                <Button type="button" variant="outline" disabled={busy}>
                  {t("close")}
                </Button>
              </AlertDialog.Cancel>
              <Button type="submit" disabled={!canSubmit || busy} aria-busy={busy}>
                {submitLabel}
              </Button>
            </div>
          </form>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
