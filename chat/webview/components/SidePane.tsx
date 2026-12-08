import { useSession } from "../store";
import { CommandPanel } from "./panels/CommandPanel";
import { DetailsPane } from "./DetailsPane";
import { OverviewPane } from "./OverviewPane";
import { PlanPane } from "./PlanPane";
import { WorkflowPane } from "./WorkflowPane";

export function SidePane({ sessionId }: { sessionId: string }) {
  const { ui, overview } = useSession(sessionId);
  switch (ui.side) {
    case "plan":
      return <PlanPane sessionId={sessionId} />;
    case "workflow":
      return <WorkflowPane sessionId={sessionId} />;
    case "panel":
      return <CommandPanel sessionId={sessionId} />;
    default:
      return overview ? <OverviewPane sessionId={sessionId} overview={overview} /> : <DetailsPane sessionId={sessionId} />;
  }
}
