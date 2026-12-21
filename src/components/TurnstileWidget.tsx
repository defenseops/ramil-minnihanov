"use client";

import { useEffect, useRef, useState } from "react";

type TurnstileApi = {
  render: (container: HTMLElement, options: {
    sitekey: string;
    action: string;
    callback: (token: string) => void;
    "expired-callback": () => void;
    "error-callback": () => void;
  }) => string;
  remove: (widgetId: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let scriptPromise: Promise<TurnstileApi> | undefined;

function loadTurnstile(): Promise<TurnstileApi> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (!scriptPromise) {
    scriptPromise = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      script.async = true;
      script.onload = () => {
        if (window.turnstile) resolve(window.turnstile);
        else {
          script.remove();
          scriptPromise = undefined;
          reject(new Error("Turnstile unavailable"));
        }
      };
      script.onerror = () => {
        script.remove();
        scriptPromise = undefined;
        reject(new Error("Turnstile unavailable"));
      };
      document.head.appendChild(script);
    });
  }
  return scriptPromise;
}

export default function TurnstileWidget({ onToken }: { onToken: (token: string | null) => void }) {
  const container = useRef<HTMLDivElement>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;

  useEffect(() => {
    let cancelled = false;
    let api: TurnstileApi | undefined;
    let widgetId: string | undefined;
    onToken(null);
    if (siteKey) {
      loadTurnstile().then((loaded) => {
        if (cancelled || !container.current) return;
        api = loaded;
        widgetId = api.render(container.current, {
          sitekey: siteKey,
          action: "lead",
          callback: (token) => { onToken(token); setError(false); },
          "expired-callback": () => onToken(null),
          "error-callback": () => { onToken(null); setError(true); },
        });
      }).catch(() => { if (!cancelled) setError(true); });
    }
    return () => {
      cancelled = true;
      if (api && widgetId !== undefined) api.remove(widgetId);
    };
  }, [siteKey, onToken, attempt]);

  return (
    <div>
      <div ref={container} />
      {(!siteKey || error) && (
        <div role="alert" style={{ fontSize: 13, color: "var(--accent)" }}>
          Проверка безопасности недоступна. {siteKey && (
            <button type="button" onClick={() => { setError(false); setAttempt((value) => value + 1); }}>
              Повторить
            </button>
          )}
        </div>
      )}
    </div>
  );
}
