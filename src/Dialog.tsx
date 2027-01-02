import { useEffect, useRef, type ReactNode } from "react";

export function Dialog({ title, className, actions, onClose, children }: { title: string; className?: string; /** Next to Close. */ actions?: ReactNode; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current!.showModal();
  }, []);
  return (
    <dialog ref={ref} className={className} onClose={onClose} aria-label={title}>
      <h2>{title}</h2>
      {children}
      <div className="row end"><button onClick={() => ref.current!.close()}>{actions ? "Cancel" : "Close"}</button>{actions}</div>
    </dialog>
  );
}
