import { useEffect, useRef, useState } from "react";

export interface MenuItem {
  label: string;
  shortcut?: string;
  disabled?: boolean;
  separatorBefore?: boolean;
  onSelect: () => void;
}

export interface Menu {
  label: string;
  items: MenuItem[];
}

export function MenuBar({ menus }: { menus: Menu[] }) {
  const [open, setOpen] = useState<number | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open === null) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node)) setOpen(null);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  return (
    <div className="sap-menubar" ref={ref} role="menubar">
      {menus.map((menu, i) => (
        <span
          key={menu.label}
          role="menuitem"
          aria-haspopup="true"
          aria-expanded={open === i}
          className={open === i ? "ov-menu-open" : undefined}
          onMouseDown={() => setOpen(open === i ? null : i)}
          onMouseEnter={() => open !== null && setOpen(i)}
        >
          {menu.label}
          {open === i && (
            <div className="ov-menu" role="menu" onMouseDown={(e) => e.stopPropagation()}>
              {menu.items.map((item) => (
                <div key={item.label}>
                  {item.separatorBefore && <div className="ov-menu-sep" />}
                  <button
                    type="button"
                    role="menuitem"
                    className="ov-menu-item"
                    disabled={item.disabled}
                    onClick={() => {
                      setOpen(null);
                      item.onSelect();
                    }}
                  >
                    <span>{item.label}</span>
                    {item.shortcut && <span className="ov-menu-shortcut">{item.shortcut}</span>}
                  </button>
                </div>
              ))}
            </div>
          )}
        </span>
      ))}
    </div>
  );
}
