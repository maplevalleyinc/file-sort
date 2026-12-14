import * as React from 'react';

const MOBILE_BREAKPOINT = 768;

export function isMobileAppMode() {
  if (typeof window === "undefined") return false;
  const userAgentMobile =
    /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ||
    Boolean(
      (navigator as Navigator & { userAgentData?: { mobile?: boolean } })
        .userAgentData?.mobile,
    );
  const compactTouchDevice =
    Math.min(
      window.innerWidth,
      window.visualViewport?.width ?? window.innerWidth,
      window.screen?.width ?? window.innerWidth,
    ) < MOBILE_BREAKPOINT;

  return userAgentMobile || compactTouchDevice;
}

export function useIsMobile() {
  const [isMobile, setIsMobile] = React.useState(
    () =>
      typeof window !== "undefined" &&
      isMobileAppMode(),
  );

  React.useEffect(() => {
    const mql = window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT - 1}px)`);
    const onChange = () => {
      setIsMobile(isMobileAppMode());
    };
    mql.addEventListener('change', onChange);
    setIsMobile(isMobileAppMode());
    return () => mql.removeEventListener('change', onChange);
  }, []);

  return isMobile;
}
