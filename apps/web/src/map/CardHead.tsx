import type { ReactNode } from "react";
import { Icon } from "../project/icons";

/** The top of everything that opens next to the map: what it is about, in its color. */
export function CardHead({
  children,
  note,
  closeLabel,
  onClose,
}: {
  children: ReactNode;
  /** Under the name: where it is, or how much. */
  note?: ReactNode;
  closeLabel?: string;
  onClose?: () => void;
}) {
  return (
    <div className="dm-side-head">
      <div className="min-w-0">
        <h2>{children}</h2>
        {note && <p className="dm-side-note">{note}</p>}
      </div>
      {onClose && (
        <button aria-label={closeLabel} className="dp-round" onClick={onClose} type="button">
          <Icon name="close" />
        </button>
      )}
    </div>
  );
}
