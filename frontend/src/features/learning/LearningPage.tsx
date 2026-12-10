import { useEffect, useRef, useState } from "react";
import { versionTracks } from "./curriculum";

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
  const [activeVersionIndex, setActiveVersionIndex] = useState(0);
  const [activePhaseIndex, setActivePhaseIndex] = useState(0);
  const [completed, setCompleted] = useState(readProgress);
  const [storageUnavailable, setStorageUnavailable] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const moveFocus = useRef(false);

  const track = versionTracks[activeVersionIndex];
  const phase = track.phases[activePhaseIndex] ?? track.phases[0];
  const nextPhase = track.phases[activePhaseIndex + 1];
  const nextTrack = !nextPhase ? versionTracks[activeVersionIndex + 1] : undefined;

  const completedCount = phase.exercises.filter(([title]) =>
    completed.includes(exerciseKey(phase.id, title)),
  ).length;

  useEffect(() => {
    if (moveFocus.current) {
      heading.current?.focus();
      moveFocus.current = false;
    }
  }, [activeVersionIndex, activePhaseIndex]);

  function selectVersion(vIndex: number) {
    setActiveVersionIndex(vIndex);
    setActivePhaseIndex(0);
  }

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
        <p>Build a repository agent, then measure and evolve it across V1–V10.</p>
      </div>
      <div className="roadmap">
        <nav className="phases" aria-label="Versions and phases">
          <h2>Version</h2>
          <div className="version-pills" role="tablist" aria-label="Roadmap versions">
            {versionTracks.map((v, idx) => (
              <button
                key={v.id}
                type="button"
                role="tab"
                className="verdict-btn"
                data-active={idx === activeVersionIndex}
                aria-selected={idx === activeVersionIndex}
                onClick={() => selectVersion(idx)}
              >
                {v.id}
              </button>
            ))}
          </div>

          <h2 style={{ marginTop: "1rem" }}>{track.id} phases</h2>
          <ol>
            {track.phases.map((item, index) => (
              <li key={item.id}>
                <button
                  type="button"
                  aria-current={index === activePhaseIndex ? "step" : undefined}
                  onClick={() => setActivePhaseIndex(index)}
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
            {track.id} phase
            <select
              value={activePhaseIndex}
              onChange={(event) => setActivePhaseIndex(Number(event.target.value))}
            >
              {track.phases.map((item, index) => (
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
                {track.id} · {track.title} · Phase {activePhaseIndex + 1} /{" "}
                {track.phases.length}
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
              {activeVersionIndex === 0 && activePhaseIndex === 0 && (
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

          {nextPhase ? (
            <button
              className="next-phase"
              type="button"
              onClick={() => {
                moveFocus.current = true;
                setActivePhaseIndex(activePhaseIndex + 1);
              }}
            >
              <span>Next {track.id} phase</span>
              <strong>{nextPhase.title}</strong>
            </button>
          ) : nextTrack ? (
            <button
              className="next-phase"
              type="button"
              onClick={() => {
                moveFocus.current = true;
                setActiveVersionIndex(activeVersionIndex + 1);
                setActivePhaseIndex(0);
              }}
            >
              <span>Next version</span>
              <strong>
                {nextTrack.id} · {nextTrack.title}
              </strong>
            </button>
          ) : null}
        </div>
      </div>
    </main>
  );
}
