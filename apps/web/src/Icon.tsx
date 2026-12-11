import iconsUrl from "./retro/icons.svg";

/** A 16x16 pixel icon from the Retro sprite. */
export function Icon({ name, size = 16 }: { name: string; size?: number }) {
  return (
    <svg className="ov-icon" width={size} height={size} aria-hidden="true">
      <use href={`${iconsUrl}#${name}`} />
    </svg>
  );
}
