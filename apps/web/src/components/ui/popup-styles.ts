// Without will-change, Chromium re-snaps text after the scale-in at fractional zoom, so hovered rows jump a pixel.
const POPUP_MOTION_CLASS =
  "origin-(--transform-origin) will-change-[scale] transition-[scale,opacity] duration-220 ease-drawer data-ending-style:pointer-events-none data-ending-style:duration-130 data-ending-style:scale-97 data-starting-style:scale-95 data-ending-style:opacity-0 data-starting-style:opacity-0 motion-reduce:transition-none";

const POPUP_ENTER_CLASS =
  "transition-[scale,opacity] duration-220 ease-drawer starting:scale-95 starting:opacity-0 motion-reduce:transition-none";

export { POPUP_ENTER_CLASS, POPUP_MOTION_CLASS };
