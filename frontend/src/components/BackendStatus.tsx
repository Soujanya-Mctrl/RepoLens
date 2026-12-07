import { useEffect, useState } from "react";
import { type BackendHealthStatus, fetchHealth } from "../lib/api";

export function BackendStatus() {
  const [status, setStatus] = useState<BackendHealthStatus>("connecting");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => {
      setStatus("unavailable");
      controller.abort();
    }, 5_000);

    async function checkHealth() {
      try {
        const healthy = await fetchHealth(controller.signal);
        if (!controller.signal.aborted) {
          setStatus(healthy ? "healthy" : "unavailable");
        }
      } catch {
        if (!controller.signal.aborted) setStatus("unavailable");
      } finally {
        window.clearTimeout(timeout);
      }
    }

    void checkHealth();
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [attempt]);

  return (
    <div className="backend">
      <span className="backend-status" data-status={status} role="status">
        Backend: {status}
      </span>
      <button
        className="retry"
        type="button"
        aria-disabled={status === "connecting"}
        onClick={() => {
          if (status === "connecting") return;
          setStatus("connecting");
          setAttempt(attempt + 1);
        }}
      >
        Recheck
      </button>
    </div>
  );
}
