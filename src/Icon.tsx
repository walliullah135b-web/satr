const paths = {
  play: <path d="M7 4.5v15l12-7.5z" fill="currentColor" stroke="none" />,
  pause: <path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" fill="currentColor" stroke="none" />,
  back: <path d="M15 6l-7 6 7 6M5 6v12" />,
  next: <path d="M9 6l7 6-7 6M19 6v12" />,
  undo: <path d="M8 5 4 9l4 4M4 9h10a6 6 0 0 1 0 12h-3" />,
  redo: <path d="m16 5 4 4-4 4M20 9H10a6 6 0 0 0 0 12h3" />,
  open: <path d="M4 19V6h5l2 3h9v10z" />,
  trash: <path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13" />,
  box: <rect x="4" y="6" width="16" height="12" rx="1" />,
  oval: <ellipse cx="12" cy="12" rx="8.5" ry="6.5" />,
  free: <path d="M5 15c-2-6 3-10 8-9s8 5 5 9-5-1-7 2-5 2-6-2z" />,
  split: <path d="M12 3v18M4 8h4v8H4M20 8h-4v8h4" />,
};
export const Icon = ({ name }: { name: keyof typeof paths }) => (
  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>
);
