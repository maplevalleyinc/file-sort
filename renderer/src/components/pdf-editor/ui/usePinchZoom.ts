import { useEffect, useRef } from 'react';

/**
 * Pinch-to-zoom (touch) and ctrl/cmd-wheel zoom (mouse & trackpad pinch) for
 * the PDF scroll container.
 *
 * PDF.js re-renders pages at the committed scale, which is far too expensive
 * to run on every gesture frame on a phone. Instead the live gesture applies
 * a cheap CSS transform to the page stack for immediate feedback, then
 * commits a single scale change when the gesture settles. The caller
 * receives an anchor describing the focal point so it can re-adjust scroll
 * and keep the content under the fingers stationary across the re-render.
 *
 * Touch pairing is tracked by the hook itself in a Map keyed by touch
 * identifier. TouchEvent.targetTouches CANNOT be used for this: it only
 * lists touches that began on the event's own target element, so two fingers
 * landing on different descendants (two pages, or page + background) would
 * never count as a pinch. Any touch whose events reach the container started
 * inside it, which is exactly the population we need.
 *
 * Browser page zoom is already disabled by the viewport meta, but the
 * browser would still claim a two-finger gesture as a scroll — so touch
 * handlers are non-passive and preventDefault once a second finger lands.
 * One-finger interaction is deliberately untouched: native scrolling (and
 * therefore one-finger panning) keeps working. If the browser already owns
 * an active scroll (touchmove arrives non-cancelable), the pinch is aborted
 * instead of fighting it.
 */

// Keep in sync with the zoom clamps in PdfRibbon and the fit-scale effect.
const MIN_SCALE = 0.25;
const MAX_SCALE = 5;
/** Scale deltas smaller than this are treated as "no zoom happened". */
const COMMIT_EPSILON = 0.01;
/** A pause in ctrl-wheel events longer than this commits the zoom. */
const WHEEL_IDLE_COMMIT_MS = 180;

export type ZoomCommitAnchor = {
  /** Focal point in content-element coordinates, measured at the old scale. */
  fx: number;
  fy: number;
  /** Client position the focal point should occupy after the commit. */
  clientX: number;
  clientY: number;
  oldScale: number;
};

type GestureState = {
  kind: 'touch' | 'wheel';
  contentLeft: number;
  contentTop: number;
  fx: number;
  fy: number;
  committedScale: number;
  k: number;
  clientX: number;
  clientY: number;
  /** Distance between the two fingers when the pinch began (touch only). */
  startDistance: number;
  /** The two tracked touch identifiers driving the pinch (touch only). */
  touchIds: [number, number] | null;
};

export function usePinchZoom({
  containerRef,
  contentRef,
  scale,
  enabled,
  onCommit,
}: {
  containerRef: React.RefObject<HTMLDivElement | null>;
  contentRef: React.RefObject<HTMLDivElement | null>;
  scale: number;
  enabled: boolean;
  onCommit: (nextScale: number, anchor: ZoomCommitAnchor) => void;
}): void {
  // Latest values without re-attaching listeners on every render.
  const scaleRef = useRef(scale);
  scaleRef.current = scale;
  const onCommitRef = useRef(onCommit);
  onCommitRef.current = onCommit;

  useEffect(() => {
    const container = containerRef.current;
    const content = contentRef.current;
    if (!enabled || !container || !content) return;

    let gesture: GestureState | null = null;
    let wheelIdleTimer: number | null = null;
    // Touches currently inside the container (their events reached us), by
    // identifier. Touch events always target the element the touch STARTED
    // on, so start/move/end for these touches keep bubbling here even if the
    // finger wanders outside the container.
    const trackedTouches = new Map<number, { x: number; y: number }>();

    const applyTransform = () => {
      if (!gesture) return;
      // With transform-origin 0 0, content point fx maps to k*fx + tx in the
      // wrapper's local frame; solve tx so the focal point tracks the current
      // finger midpoint (which also gives two-finger panning for free).
      const tx = gesture.clientX - gesture.contentLeft - gesture.k * gesture.fx;
      const ty = gesture.clientY - gesture.contentTop - gesture.k * gesture.fy;
      content.style.transformOrigin = '0 0';
      content.style.transform = `translate(${tx}px, ${ty}px) scale(${gesture.k})`;
      content.style.willChange = 'transform';
    };

    const clearTransform = () => {
      content.style.transform = '';
      content.style.transformOrigin = '';
      content.style.willChange = '';
    };

    const begin = (
      kind: GestureState['kind'],
      clientX: number,
      clientY: number,
      startDistance: number,
      touchIds: [number, number] | null,
    ) => {
      // The rect below anchors all gesture math; it must be transform-free.
      clearTransform();
      const rect = content.getBoundingClientRect();
      gesture = {
        kind,
        contentLeft: rect.left,
        contentTop: rect.top,
        fx: clientX - rect.left,
        fy: clientY - rect.top,
        committedScale: scaleRef.current,
        k: 1,
        clientX,
        clientY,
        startDistance,
        touchIds,
      };
    };

    const clampK = (k: number, committedScale: number) =>
      Math.min(
        MAX_SCALE / committedScale,
        Math.max(MIN_SCALE / committedScale, k),
      );

    const finish = () => {
      if (!gesture) return;
      const { committedScale, k, fx, fy, clientX, clientY } = gesture;
      gesture = null;
      // Clear the transform in the same task as the scale commit: React
      // flushes the new layout before the next paint, so the old-scale frame
      // is never shown untransformed.
      clearTransform();
      const nextScale = committedScale * k;
      if (Math.abs(nextScale - committedScale) < COMMIT_EPSILON) return;
      onCommitRef.current(nextScale, {
        fx,
        fy,
        clientX,
        clientY,
        oldScale: committedScale,
      });
    };

    const cancel = () => {
      gesture = null;
      clearTransform();
    };

    const pinchPair = ():
      | { a: { x: number; y: number }; b: { x: number; y: number } }
      | null => {
      if (!gesture?.touchIds) return null;
      const a = trackedTouches.get(gesture.touchIds[0]);
      const b = trackedTouches.get(gesture.touchIds[1]);
      return a && b ? { a, b } : null;
    };

    const distance = (a: { x: number; y: number }, b: { x: number; y: number }) =>
      Math.hypot(a.x - b.x, a.y - b.y);

    const midpoint = (a: { x: number; y: number }, b: { x: number; y: number }) => ({
      x: (a.x + b.x) / 2,
      y: (a.y + b.y) / 2,
    });

    /**
     * A pinch finger lifted but two tracked touches remain (three-finger
     * case): continue the SAME gesture on the surviving pair. No touchstart
     * will fire for them, so without this the pinch would dead-end. Re-basing
     * (instead of commit + restart) keeps the transform visually seamless and
     * avoids racing React's async scale commit. The focal point is re-derived
     * so the currently applied transform is unchanged at the swap instant,
     * and the distance baseline is chosen so scaling continues from the
     * current k.
     */
    const rebaseOntoRemainingPair = (): boolean => {
      if (!gesture || gesture.kind !== 'touch') return false;
      if (trackedTouches.size !== 2) return false;
      const [idA, idB] = Array.from(trackedTouches.keys()) as [number, number];
      const a = trackedTouches.get(idA)!;
      const b = trackedTouches.get(idB)!;
      const dist = distance(a, b);
      if (dist <= 0) return false;
      const mid = midpoint(a, b);
      const tx = gesture.clientX - gesture.contentLeft - gesture.k * gesture.fx;
      const ty = gesture.clientY - gesture.contentTop - gesture.k * gesture.fy;
      gesture.fx = (mid.x - gesture.contentLeft - tx) / gesture.k;
      gesture.fy = (mid.y - gesture.contentTop - ty) / gesture.k;
      gesture.clientX = mid.x;
      gesture.clientY = mid.y;
      gesture.startDistance = dist / gesture.k;
      gesture.touchIds = [idA, idB];
      return true;
    };

    const onTouchStart = (event: TouchEvent) => {
      for (let i = 0; i < event.changedTouches.length; i++) {
        const touch = event.changedTouches[i];
        trackedTouches.set(touch.identifier, {
          x: touch.clientX,
          y: touch.clientY,
        });
      }
      if (trackedTouches.size === 2) {
        // Second finger just landed inside the container: this is a pinch.
        // Without preventDefault the browser claims the two-finger gesture
        // and cancels the stream before we can measure it.
        event.preventDefault();
        if (gesture?.kind === 'wheel') finish();
        const [idA, idB] = Array.from(trackedTouches.keys()) as [number, number];
        const a = trackedTouches.get(idA)!;
        const b = trackedTouches.get(idB)!;
        const mid = midpoint(a, b);
        begin('touch', mid.x, mid.y, distance(a, b), [idA, idB]);
      } else if (trackedTouches.size > 2 && gesture?.kind === 'touch') {
        // Extra fingers don't join the pinch, but keep the browser out.
        event.preventDefault();
      }
    };

    const onTouchMove = (event: TouchEvent) => {
      for (let i = 0; i < event.changedTouches.length; i++) {
        const touch = event.changedTouches[i];
        if (trackedTouches.has(touch.identifier)) {
          trackedTouches.set(touch.identifier, {
            x: touch.clientX,
            y: touch.clientY,
          });
        }
      }
      if (gesture?.kind !== 'touch') return;
      if (!event.cancelable) {
        // The browser already owns this gesture as a scroll (e.g. the second
        // finger landed mid-momentum). Don't fight it — abort the pinch.
        cancel();
        return;
      }
      event.preventDefault();
      const pair = pinchPair();
      if (!pair || gesture.startDistance <= 0) return;
      const mid = midpoint(pair.a, pair.b);
      gesture.k = clampK(
        distance(pair.a, pair.b) / gesture.startDistance,
        gesture.committedScale,
      );
      gesture.clientX = mid.x;
      gesture.clientY = mid.y;
      applyTransform();
    };

    const removeEndedTouches = (event: TouchEvent) => {
      let pinchFingerLifted = false;
      for (let i = 0; i < event.changedTouches.length; i++) {
        const id = event.changedTouches[i].identifier;
        trackedTouches.delete(id);
        if (gesture?.touchIds?.includes(id)) pinchFingerLifted = true;
      }
      return pinchFingerLifted;
    };

    const onTouchEnd = (event: TouchEvent) => {
      const pinchFingerLifted = removeEndedTouches(event);
      if (gesture?.kind === 'touch' && pinchFingerLifted) {
        if (!rebaseOntoRemainingPair()) finish();
      }
    };

    const onTouchCancel = (event: TouchEvent) => {
      const pinchFingerLifted = removeEndedTouches(event);
      if (gesture?.kind === 'touch' && pinchFingerLifted) {
        if (!rebaseOntoRemainingPair()) cancel();
      }
    };

    const onWheel = (event: WheelEvent) => {
      // Plain wheel keeps scrolling; ctrl-wheel is the near-universal zoom
      // convention and is also what trackpad pinches synthesize.
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      if (gesture?.kind === 'touch') return;
      if (!gesture) begin('wheel', event.clientX, event.clientY, 0, null);
      if (!gesture) return;
      const factor = Math.exp(-event.deltaY * 0.0018);
      gesture.k = clampK(gesture.k * factor, gesture.committedScale);
      gesture.clientX = event.clientX;
      gesture.clientY = event.clientY;
      applyTransform();
      if (wheelIdleTimer !== null) window.clearTimeout(wheelIdleTimer);
      wheelIdleTimer = window.setTimeout(() => {
        wheelIdleTimer = null;
        if (gesture?.kind === 'wheel') finish();
      }, WHEEL_IDLE_COMMIT_MS);
    };

    // iOS Safari additionally fires proprietary gesture events for pinches;
    // preventing them stops Safari from zooming the page itself even when
    // accessibility settings override the viewport meta.
    const onNativeGesture = (event: Event) => event.preventDefault();

    container.addEventListener('touchstart', onTouchStart, { passive: false });
    container.addEventListener('touchmove', onTouchMove, { passive: false });
    container.addEventListener('touchend', onTouchEnd);
    container.addEventListener('touchcancel', onTouchCancel);
    container.addEventListener('wheel', onWheel, { passive: false });
    container.addEventListener('gesturestart', onNativeGesture);
    container.addEventListener('gesturechange', onNativeGesture);
    container.addEventListener('gestureend', onNativeGesture);

    return () => {
      container.removeEventListener('touchstart', onTouchStart);
      container.removeEventListener('touchmove', onTouchMove);
      container.removeEventListener('touchend', onTouchEnd);
      container.removeEventListener('touchcancel', onTouchCancel);
      container.removeEventListener('wheel', onWheel);
      container.removeEventListener('gesturestart', onNativeGesture);
      container.removeEventListener('gesturechange', onNativeGesture);
      container.removeEventListener('gestureend', onNativeGesture);
      if (wheelIdleTimer !== null) window.clearTimeout(wheelIdleTimer);
      trackedTouches.clear();
      cancel();
    };
  }, [enabled, containerRef, contentRef]);
}
