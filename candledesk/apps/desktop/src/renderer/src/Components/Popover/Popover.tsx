import { useEffect, useRef, useState, type ReactNode } from 'react';
import './Popover.scss';

interface Props {
  button: (open: boolean, toggle: () => void) => ReactNode;
  children: (close: () => void) => ReactNode;
  align?: 'left' | 'right';
  /** Abre por baixo (barras de cima) ou ao lado (barra de desenho). */
  placement?: 'bottom' | 'side';
}

const Popover = ({ button, children, align = 'left', placement = 'bottom' }: Props) => {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="popover" ref={root}>
      {button(open, () => {
        if (!open && placement === 'side') {
          // Ao lado do grupo, fixo no ecrã: a barra de desenho tem scroll e cortaria o menu.
          const r = (root.current?.parentElement ?? root.current)?.getBoundingClientRect();
          if (r) setPos({ top: Math.min(r.top, window.innerHeight - 320), left: r.right + 6 });
        }
        setOpen((o) => !o);
      })}
      {open && (
        <div className={`popover-panel ${align} ${placement}`} style={placement === 'side' && pos ? { position: 'fixed', top: pos.top, left: pos.left } : undefined}>
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
};

export default Popover;
