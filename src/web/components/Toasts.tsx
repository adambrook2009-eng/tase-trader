import { useEffect } from 'react';

export interface Toast {
  id: string;
  level: 'info' | 'warning' | 'critical' | 'success' | 'error';
  title: string;
  message: string;
}

export function Toasts({ toasts, onDismiss }: { toasts: Toast[]; onDismiss: (id: string) => void }) {
  return (
    <div className="toasts">
      {toasts.slice(-5).map((t) => (
        <ToastItem key={t.id} toast={t} onDismiss={onDismiss} />
      ))}
    </div>
  );
}

function ToastItem({ toast, onDismiss }: { toast: Toast; onDismiss: (id: string) => void }) {
  useEffect(() => {
    const t = setTimeout(() => onDismiss(toast.id), toast.level === 'critical' ? 12_000 : 6_000);
    return () => clearTimeout(t);
  }, [toast.id, toast.level, onDismiss]);
  return (
    <div className={`toast toast-${toast.level}`} onClick={() => onDismiss(toast.id)}>
      <b>{toast.title}</b>
      <div className="small">{toast.message}</div>
    </div>
  );
}
