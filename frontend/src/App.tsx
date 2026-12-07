import { useEffect, useState } from "react";

const apiOrigin = "http://localhost:8000";
type Status = "connecting" | "healthy" | "unavailable";

export function App() {
  const [status, setStatus] = useState<Status>("connecting");

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setStatus("unavailable");
      controller.abort();
    }, 5_000);

    async function checkHealth() {
      try {
        const response = await fetch(`${apiOrigin}/api/health`, {
          signal: controller.signal,
        });
        if (!response.ok) throw new Error("Health check failed");

        const health = await response.json();
        if (!controller.signal.aborted) {
          setStatus(health?.status === "healthy" ? "healthy" : "unavailable");
        }
      } catch {
        if (!controller.signal.aborted) setStatus("unavailable");
      } finally {
        window.clearTimeout(timer);
      }
    }

    void checkHealth();
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, []);

  return (
    <main>
      <h1>RepoLens</h1>
      <p role="status">
        Backend status: <strong data-status={status}>{status}</strong>
      </p>
      {status === "healthy" && <a href={`${apiOrigin}/docs`}>Open API docs</a>}
    </main>
  );
}
