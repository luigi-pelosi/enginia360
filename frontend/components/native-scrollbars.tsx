"use client";

import { useEffect } from "react";

export function NativeScrollbars() {
  useEffect(() => {
    const timers = new Map<Element, number>();
    const attribute = "data-native-scrolling";

    function onScroll(event: Event) {
      const target = event.target === document ? document.documentElement : event.target;
      if (!(target instanceof Element) || target.hasAttribute("data-radix-scroll-area-viewport")) return;

      const timer = timers.get(target);
      if (timer !== undefined) window.clearTimeout(timer);
      else target.setAttribute(attribute, "");

      timers.set(target, window.setTimeout(() => {
        target.removeAttribute(attribute);
        timers.delete(target);
      }, 600));
    }

    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
    return () => {
      document.removeEventListener("scroll", onScroll, true);
      for (const [target, timer] of timers) {
        window.clearTimeout(timer);
        target.removeAttribute(attribute);
      }
    };
  }, []);

  return null;
}
