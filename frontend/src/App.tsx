import { Suspense, lazy, useEffect, useState } from "react";
import { BackendStatus } from "./components/BackendStatus";
import { WorkbenchPage } from "./features/workbench/WorkbenchPage";

const ArchitecturePage = lazy(() =>
  import("./features/architecture/ArchitecturePage").then((m) => ({
    default: m.ArchitecturePage,
  })),
);
const ComparePage = lazy(() =>
  import("./features/compare/ComparePage").then((m) => ({
    default: m.ComparePage,
  })),
);
const EvalPage = lazy(() =>
  import("./features/eval/EvalPage").then((m) => ({
    default: m.EvalPage,
  })),
);
const ExplorerPage = lazy(() =>
  import("./features/explorer/ExplorerPage").then((m) => ({
    default: m.ExplorerPage,
  })),
);
const LearningPage = lazy(() =>
  import("./features/learning/LearningPage").then((m) => ({
    default: m.LearningPage,
  })),
);

type Route = "/" | "/explorer" | "/compare" | "/eval" | "/learn" | "/architecture";

function normalizeRoute(pathname: string): Route {
  if (pathname.startsWith("/explorer")) return "/explorer";
  if (pathname.startsWith("/compare")) return "/compare";
  if (pathname.startsWith("/eval")) return "/eval";
  if (pathname.startsWith("/learn")) return "/learn";
  if (pathname.startsWith("/architecture")) return "/architecture";
  return "/";
}

export function App() {
  const [route, setRoute] = useState<Route>(() =>
    normalizeRoute(window.location.pathname),
  );

  useEffect(() => {
    function handlePopState() {
      setRoute(normalizeRoute(window.location.pathname));
    }
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  function navigate(path: string) {
    const next = normalizeRoute(path);
    if (next !== route) {
      window.history.pushState(null, "", next);
      setRoute(next);
      window.scrollTo({ top: 0 });
    }
  }

  return (
    <>
      <header className="site-header">
        <div className="frame header-inner">
          <div className="header-left">
            <a
              className="wordmark"
              href="/"
              onClick={(event) => {
                event.preventDefault();
                navigate("/");
              }}
            >
              <i aria-hidden="true" />
              RepoLens
            </a>
            <nav className="top-nav" aria-label="Primary">
              <a
                href="/"
                aria-current={route === "/" ? "page" : undefined}
                onClick={(event) => {
                  event.preventDefault();
                  navigate("/");
                }}
              >
                Workbench
              </a>
              <a
                href="/explorer"
                aria-current={route === "/explorer" ? "page" : undefined}
                onClick={(event) => {
                  event.preventDefault();
                  navigate("/explorer");
                }}
              >
                Explorer
              </a>
              <a
                href="/compare"
                aria-current={route === "/compare" ? "page" : undefined}
                onClick={(event) => {
                  event.preventDefault();
                  navigate("/compare");
                }}
              >
                Compare
              </a>
              <a
                href="/eval"
                aria-current={route === "/eval" ? "page" : undefined}
                onClick={(event) => {
                  event.preventDefault();
                  navigate("/eval");
                }}
              >
                Eval
              </a>
              <a
                href="/learn"
                aria-current={route === "/learn" ? "page" : undefined}
                onClick={(event) => {
                  event.preventDefault();
                  navigate("/learn");
                }}
              >
                Learn
              </a>
              <a
                href="/architecture"
                aria-current={route === "/architecture" ? "page" : undefined}
                onClick={(event) => {
                  event.preventDefault();
                  navigate("/architecture");
                }}
              >
                Architecture
              </a>
            </nav>
          </div>
          <BackendStatus />
        </div>
      </header>

      <Suspense fallback={<main className="frame"><p className="tree-meta">Loading view...</p></main>}>
        {route === "/learn" ? (
          <LearningPage onNavigate={navigate} />
        ) : route === "/explorer" ? (
          <ExplorerPage />
        ) : route === "/compare" ? (
          <ComparePage />
        ) : route === "/eval" ? (
          <EvalPage />
        ) : route === "/architecture" ? (
          <ArchitecturePage />
        ) : (
          <WorkbenchPage onNavigate={navigate} />
        )}
      </Suspense>
    </>
  );
}
