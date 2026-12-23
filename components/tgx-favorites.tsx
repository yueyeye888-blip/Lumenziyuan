"use client";

import { useEffect, useRef, useState } from "react";

type TgxFavorites = {
  readonly count: number;
  mount: (host: HTMLElement) => () => void;
};

declare global {
  interface Window {
    lumenTgxFavorites?: TgxFavorites;
  }
}

// On installations without the TGX catalog, keep the existing eSIM-only view.
export function useTgxFavorites(active: boolean, esimCount: number) {
  const [count, setCount] = useState<number | null>(null);
  const [tab, setTab] = useState<"esim" | "tgx" | null>(null);
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const sync = () => setCount(window.lumenTgxFavorites?.count ?? null);
    window.addEventListener("lumen:tgx-favorites", sync);
    sync();
    return () => window.removeEventListener("lumen:tgx-favorites", sync);
  }, []);
  const showTgx = active && count !== null &&
    (tab === "tgx" || (tab === null && !esimCount && count > 0));
  useEffect(() => {
    if (!active) setTab(null);
    else if (showTgx) setTab("tgx");
  }, [active, showTgx]);
  useEffect(() => {
    if (showTgx && host.current) return window.lumenTgxFavorites?.mount(host.current);
  }, [showTgx]);

  const panel = active && count !== null && (
    <section className="tgx-saved">
      <div className="tgx-saved-switch">
        <button type="button" aria-pressed={!showTgx} onClick={() => setTab("esim")}>
          eSIM <span>{esimCount}</span>
        </button>
        <button type="button" aria-pressed={showTgx} onClick={() => setTab("tgx")}>
          TGX <span>{count}</span>
        </button>
      </div>
      {showTgx && <div ref={host} data-tgx-saved-host="" />}
    </section>
  );
  return { count: count ?? 0, showTgx, panel };
}
