import { useId, type ReactNode } from "react";
import "./styles/runtime-config.css";

/**
 * Two pieces shared by the Agent CLI config details: sections (title, one line of explanation,
 * actions on the right) and a loading placeholder while data loads. Kept in its own file: the
 * config panel and the skills and providers sub-panels all use them, without import cycles.
 */

/** Placeholder while data loads: a spinner plus a line saying what is being read, with grey bars below — clearly "loading, please wait" */
export function RuntimeLoading({ label, rows = 3 }: { label: string; rows?: number }) {
  return (
    <div className="runtime-loading" role="status" aria-live="polite">
      <div className="runtime-loading-head">
        <span className="runtime-spinner" aria-hidden="true" />
        <strong>{label}</strong>
      </div>
      <div className="runtime-skeleton" aria-hidden="true">
        {Array.from({ length: rows }, (_, index) => (
          <span key={index} />
        ))}
      </div>
    </div>
  );
}

/** One block in a detail view: title, one line of explanation, actions on the right, content below */
export function ConfigSection({
  title,
  description,
  actions,
  children,
  className,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const id = useId();
  return (
    <section
      className={className ? `runtime-section ${className}` : "runtime-section"}
      aria-labelledby={id}
    >
      <header className="runtime-section-head">
        <div>
          <h4 id={id}>{title}</h4>
          {description && <p>{description}</p>}
        </div>
        {actions && <div className="runtime-section-actions">{actions}</div>}
      </header>
      {children}
    </section>
  );
}
