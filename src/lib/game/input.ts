/** Keyboard + mouse state, read each frame by the controller and camera. */
export const input = {
  forward: false,
  back: false,
  left: false,
  right: false,
  sprint: false,
  jump: false,
  /** F: enter / leave a vehicle. */
  interact: false,
  /** Accumulated mouse delta since last frame. */
  dx: 0,
  dy: 0,
  /** Accumulated wheel delta since last frame. */
  wheel: 0,
  dragging: false,
  /** Analog stick, -1..1. X is strafe/steer, Y is back/forward (positive = back). */
  moveX: 0,
  moveY: 0,
  /** performance.now() of the last touch Jump/Brake press, so a short tap still registers. */
  jumpAt: -1000,
  /** performance.now() of the last touch Use/Exit press. */
  interactAt: -1000,
};

export function clearTouchMove() {
  input.moveX = 0;
  input.moveY = 0;
}

const KEYMAP: Record<string, keyof typeof input> = {
  KeyW: "forward",
  ArrowUp: "forward",
  KeyS: "back",
  ArrowDown: "back",
  KeyA: "left",
  ArrowLeft: "left",
  KeyD: "right",
  ArrowRight: "right",
  ShiftLeft: "sprint",
  ShiftRight: "sprint",
  Space: "jump",
  KeyF: "interact",
};

export function attachInput(target: HTMLElement) {
  const setKey = (e: KeyboardEvent, down: boolean) => {
    const k = KEYMAP[e.code];
    if (!k) return;
    (input as Record<string, unknown>)[k] = down;
    if (e.code === "Space" || e.code.startsWith("Arrow")) e.preventDefault();
  };
  const onDown = (e: KeyboardEvent) => setKey(e, true);
  const onUp = (e: KeyboardEvent) => setKey(e, false);
  const onBlur = () => {
    for (const k of Object.values(KEYMAP)) (input as Record<string, unknown>)[k] = false;
    input.dragging = false;
  };
  const onMouseMove = (e: MouseEvent) => {
    if (document.pointerLockElement === target || input.dragging) {
      input.dx += e.movementX;
      input.dy += e.movementY;
    }
  };
  const onMouseDown = (e: MouseEvent) => {
    if (e.button === 0 || e.button === 2) input.dragging = true;
  };
  const onMouseUp = () => {
    input.dragging = false;
  };
  const onWheel = (e: WheelEvent) => {
    input.wheel += e.deltaY;
  };
  const onContext = (e: Event) => e.preventDefault();

  window.addEventListener("keydown", onDown);
  window.addEventListener("keyup", onUp);
  window.addEventListener("blur", onBlur);
  window.addEventListener("mousemove", onMouseMove);
  target.addEventListener("mousedown", onMouseDown);
  window.addEventListener("mouseup", onMouseUp);
  target.addEventListener("wheel", onWheel, { passive: true });
  target.addEventListener("contextmenu", onContext);

  return () => {
    window.removeEventListener("keydown", onDown);
    window.removeEventListener("keyup", onUp);
    window.removeEventListener("blur", onBlur);
    window.removeEventListener("mousemove", onMouseMove);
    target.removeEventListener("mousedown", onMouseDown);
    window.removeEventListener("mouseup", onMouseUp);
    target.removeEventListener("wheel", onWheel);
    target.removeEventListener("contextmenu", onContext);
  };
}
