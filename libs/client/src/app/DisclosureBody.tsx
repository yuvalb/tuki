import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

// Keep the closing content only until its transition ends. Reduced motion
// and an interrupted close both settle without a duration timer.
export function DisclosureBody({
  open,
  children,
}: {
  open: boolean;
  children: ReactNode | (() => ReactNode);
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [mounted, setMounted] = useState(open);
  useLayoutEffect(() => {
    if (open) {
      setMounted(true);
      return;
    }
    const transitions = ref.current?.getAnimations() ?? [];
    if (!transitions.length) {
      setMounted(false);
      return;
    }
    let active = true;
    void Promise.allSettled(transitions.map((animation) => animation.finished)).then(() => {
      if (active) setMounted(false);
    });
    return () => {
      active = false;
    };
  }, [open]);
  return (
    <div ref={ref} className="disclosure-body" inert={!open}>
      <div>{(open || mounted) && (typeof children === "function" ? children() : children)}</div>
    </div>
  );
}
