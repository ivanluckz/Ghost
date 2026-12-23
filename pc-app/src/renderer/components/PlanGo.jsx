import { IconPlay } from './icons.jsx'

// Dry run. In PLAN mode the agent only looks and answers with a numbered list of what it WOULD do.
// When that answer is in, this bar sits above the composer: "Run it" switches to AUTO (risky steps
// still ask first) and tells the agent to carry out the plan it just gave. Nothing runs before the
// click, and AUTO's "Are you sure?" cards still apply once it does.
export default function PlanGo({ onRun, onDismiss }) {
  return (
    <div className="runbar gp-runbar" data-lg="bar" role="group" aria-label="Plan ready">
      <div className="gp-runbar-txt">
        <b>Plan ready</b>
        <span>Nothing has changed yet. Run it in AUTO, or keep chatting to adjust.</span>
      </div>
      <button type="button" className="gp-btn gp-btn-primary sm" onClick={onRun} title="Switch to AUTO and carry out the plan">
        <IconPlay size={14} /> Run it
      </button>
      <button type="button" className="gp-btn gp-btn-ghost sm" onClick={onDismiss}>
        Not now
      </button>
    </div>
  )
}
