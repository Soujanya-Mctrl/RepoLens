import { useEffect, useRef, useState } from "react";
import { experiments, phases } from "./curriculum";

const progressKey = "repolens-learning-progress";

function readProgress(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(progressKey) ?? "[]");
    return Array.isArray(saved)
      ? saved.filter((item) => typeof item === "string")
      : [];
  } catch {
    return [];
  }
}

const exerciseKey = (phaseId: string, title: string) => phaseId + "/" + title;

interface LearningPageProps {
  onNavigate: (path: string) => void;
}

export function LearningPage({ onNavigate }: LearningPageProps) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [completed, setCompleted] = useState(readProgress);
  const [storageUnavailable, setStorageUnavailable] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const moveFocus = useRef(false);
  const phase = phases[activeIndex];
  const nextPhase = phases[activeIndex + 1];
  const completedCount = phase.exercises.filter(([title]) =>
    completed.includes(exerciseKey(phase.id, title)),
  ).length;

  useEffect(() => {
    if (moveFocus.current) {
      heading.current?.focus();
      moveFocus.current = false;
    }
  }, [activeIndex]);

  function toggleExercise(title: string) {
    const key = exerciseKey(phase.id, title);
    const updated = completed.includes(key)
      ? completed.filter((item) => item !== key)
      : [...completed, key];
    setCompleted(updated);
    try {
      localStorage.setItem(progressKey, JSON.stringify(updated));
    } catch {
      setStorageUnavailable(true);
    }
  }

  return (
    <main className="frame">
      <div className="intro">
        <h1>Learning roadmap</h1>
        <p>Build a repository agent, then measure how it works.</p>
      </div>
      <div className="roadmap">
        <nav className="phases" aria-label="V1 build phases">
          <h2>V1 build phases</h2>
          <ol>
            {phases.map((item, index) => (
              <li key={item.id}>
                <button
                  type="button"
                  aria-current={index === activeIndex ? "step" : undefined}
                  onClick={() => setActiveIndex(index)}
                >
                  <span className="phase-number" aria-hidden="true">
                    {String(index + 1).padStart(2, "0")}
                  </span>
                  {item.title}
                </button>
              </li>
            ))}
          </ol>
          <label className="phase-select">
            V1 build phase
            <select
              value={activeIndex}
              onChange={(event) => setActiveIndex(Number(event.target.value))}
            >
              {phases.map((item, index) => (
                <option key={item.id} value={index}>
                  {index + 1}. {item.title}
                </option>
              ))}
            </select>
          </label>
        </nav>

        <div className="lessons">
          <section className="lesson" aria-labelledby="phase-title">
            <div className="lesson-heading">
              <p className="lesson-position">
                Phase {activeIndex + 1} / {phases.length}
              </p>
              <h2 id="phase-title" ref={heading} tabIndex={-1}>
                {phase.title}
              </h2>
              <p className="objective">{phase.objective}</p>
            </div>

            <section className="exercises" aria-labelledby="exercise-title">
              <div className="exercise-header">
                <h3 id="exercise-title">Exercises</h3>
                <span role="status">
                  {completedCount} / {phase.exercises.length} complete
                </span>
              </div>
              <ul>
                {phase.exercises.map(([title, directions], index) => (
                  <li key={title}>
                    <label className="exercise">
                      <input
                        type="checkbox"
                        aria-label={title}
                        aria-describedby={"exercise-directions-" + index}
                        checked={completed.includes(exerciseKey(phase.id, title))}
                        onChange={() => toggleExercise(title)}
                      />
                      <span>
                        <strong>{title}</strong>
                        <span
                          className="directions"
                          id={"exercise-directions-" + index}
                        >
                          {directions}
                        </span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
              {storageUnavailable && (
                <p role="status">Progress can’t be saved in this browser.</p>
              )}
            </section>

            <div className="checkpoint">
              <h3>Checkpoint</h3>
              <p>{phase.checkpoint}</p>
              {activeIndex === 0 && (
                <a
                  href="/"
                  onClick={(event) => {
                    event.preventDefault();
                    onNavigate("/");
                  }}
                >
                  Open Prompt Workbench
                </a>
              )}
            </div>
          </section>

          {nextPhase && (
            <button
              className="next-phase"
              type="button"
              onClick={() => {
                moveFocus.current = true;
                setActiveIndex(activeIndex + 1);
              }}
            >
              <span>Next phase</span>
              <strong>{nextPhase.title}</strong>
            </button>
          )}

          <details className="experiments">
            <summary>V2–V10 experiments</summary>
            <dl>
              {experiments.map(([version, technology, experiment]) => (
                <div className="experiment" key={version}>
                  <dt>
                    <span>{version}</span> {technology}
                  </dt>
                  <dd>{experiment}</dd>
                </div>
              ))}
            </dl>
          </details>
        </div>
      </div>
    </main>
  );
}
