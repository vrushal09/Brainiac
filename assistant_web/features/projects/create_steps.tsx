const STEPS = ["Project", "Connect"];

// Two dots for the create flow, so the connect screen reads as the second half of the same task.
export function Create_steps({ current }: { current: 1 | 2 }) {
  return (
    <ol className="steps" aria-label="Progress" style={{ listStyle: "none" }}>
      {STEPS.map((label, index) => (
        <li key={label} style={{ display: "contents" }}>
          {index > 0 && <span className="step_line" aria-hidden="true" />}
          <span className={`step ${index + 1 === current ? "active" : ""}`} aria-current={index + 1 === current ? "step" : undefined}>
            <span className="step_dot">{index + 1}</span>
            {label}
          </span>
        </li>
      ))}
    </ol>
  );
}
