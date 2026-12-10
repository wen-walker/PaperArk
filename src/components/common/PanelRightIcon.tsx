interface Props {
  open: boolean;
  size?: number;
}

/** Lucide PanelRightOpen / PanelRightClose, kept local to avoid a runtime icon dependency. */
export function PanelRightIcon({ open, size = 18 }: Props) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <path d="M15 3v18" />
      {open ? <path d="m10 15-3-3 3-3" /> : <path d="m8 9 3 3-3 3" />}
    </svg>
  );
}
