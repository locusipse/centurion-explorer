import {
  Activity,
  ArrowUpRight,
  CircleCheck,
  CircleX,
  List,
} from "lucide-react";
import { isFinal, layout, RunTable } from "./pages.js";
import type { RunPage } from "./engine.js";

export function dashboard(page: RunPage, names: Map<string, string>) {
  const counts = [
    { label: "Runs", count: page.runs.length, href: "/runs", Icon: List },
    {
      label: "Live",
      count: page.runs.filter((r) => !isFinal(r.status)).length,
      href: "/runs?status=live",
      Icon: Activity,
    },
    {
      label: "Completed",
      count: page.runs.filter((r) => r.status === "completed").length,
      href: "/runs?status=completed",
      Icon: CircleCheck,
    },
    {
      label: "Failed",
      count: page.runs.filter((r) => r.status === "failed").length,
      href: "/runs?status=failed",
      Icon: CircleX,
    },
  ];
  return layout(
    "Dashboard",
    <>
      <h1>Dashboard</h1>
      <div className="section-line">
        <h2>Run activity</h2>
        <span>Latest {page.runs.length} runs</span>
      </div>
      <div className="activity-cards">
        {counts.map(({ label, count, href, Icon }) => (
          <a href={href} key={label}>
            <span>
              <Icon size={18} />
              {label}
            </span>
            <strong>{count}</strong>
          </a>
        ))}
      </div>
      <div className="section-line">
        <h2>Recent runs</h2>
        <a href="/runs">
          View run history <ArrowUpRight size={15} />
        </a>
      </div>
      {page.runs.length ? (
        <RunTable runs={page.runs.slice(0, 8)} names={names} />
      ) : (
        <p>No runs recorded for this scope yet.</p>
      )}
    </>,
    "overview",
  );
}
