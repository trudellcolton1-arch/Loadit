"use client";

import { useEffect, useRef } from "react";

export default function CopyrightYear({ initialYear }: { initialYear: number | string }) {
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (ref.current) {
      ref.current.textContent = String(new Date().getFullYear());
    }
  }, [initialYear]);

  return <span ref={ref}>{initialYear}</span>;
}
