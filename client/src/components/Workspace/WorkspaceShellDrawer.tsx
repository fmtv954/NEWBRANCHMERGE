import { lazy, Suspense, useEffect } from 'react';
import { useAtom } from 'jotai';
import { Button } from '@librechat/client';
import { GitBranch, X } from 'lucide-react';
import type { WorkspaceTabId } from '~/store/workspace';
import {
  activeWorkspaceProjectIdAtom,
  activeWorkspaceTabAtom,
  workspaceDrawerOpenAtom,
} from '~/store/workspace';
import {
  ProvenanceInspectorPanel,
  TransparencyTelemetryPanel,
} from './ProvenanceAndTransparencyPanel';
import { BillingAndWalletPanel, ResearchControlPanel } from './ResearchAndBillingPanel';
import { useWorkspaceProjectQuery, useWorkspaceProjectsQuery } from '~/data-provider';
import FaceOffMindMeldPanel from './FaceOffMindMeldPanel';
import BranchReviewPane from './BranchReviewPane';
import { useLocalize } from '~/hooks';

const CanvasEditor = lazy(() => import('./CanvasEditor'));

export function WorkspaceHeaderTrigger() {
  const localize = useLocalize();
  const [open, setOpen] = useAtom(workspaceDrawerOpenAtom);

  return (
    <Button
      size="sm"
      variant={open ? 'default' : 'outline'}
      onClick={() => setOpen((prev) => !prev)}
      aria-label={localize('com_workspace_open_button')}
    >
      <GitBranch className="icon-sm" />
      <span className="hidden md:inline">{localize('com_workspace_open_button')}</span>
    </Button>
  );
}

export default function WorkspaceShellDrawer({
  conversationId,
  activeLeafMessageId,
}: {
  conversationId?: string;
  activeLeafMessageId?: string;
}) {
  const localize = useLocalize();
  const [open, setOpen] = useAtom(workspaceDrawerOpenAtom);
  const [activeTab, setActiveTab] = useAtom(activeWorkspaceTabAtom);
  const [activeProjectId, setActiveProjectId] = useAtom(activeWorkspaceProjectIdAtom);

  const { data: projectsData } = useWorkspaceProjectsQuery(open);

  useEffect(() => {
    if (!activeProjectId && projectsData?.projects[0]?.id) {
      setActiveProjectId(projectsData.projects[0].id);
    }
  }, [activeProjectId, projectsData, setActiveProjectId]);

  const { data: projectDetail } = useWorkspaceProjectQuery(open ? activeProjectId : null);
  const project = projectDetail?.project ?? null;

  if (!open) {
    return null;
  }

  const tabs: Array<{ id: WorkspaceTabId; label: string }> = [
    { id: 'branches', label: localize('com_workspace_tab_branches') },
    { id: 'canvas', label: localize('com_workspace_tab_canvas') },
    { id: 'arena', label: localize('com_workspace_tab_arena') },
    { id: 'provenance', label: localize('com_workspace_tab_provenance') },
    { id: 'research', label: localize('com_workspace_tab_research') },
    { id: 'transparency', label: localize('com_workspace_tab_transparency') },
    { id: 'billing', label: localize('com_workspace_tab_billing') },
  ];

  return (
    <aside
      data-workspace-drawer="true"
      aria-label={localize('com_workspace_open_button')}
      className="bg-surface-primary border-drawer-edge text-text-primary fixed top-0 right-0 z-30 flex h-full w-full max-w-xl flex-col border-l shadow-xl"
    >
      {/* Top Bar */}
      <div className="border-border-light flex items-center justify-between gap-2 border-b px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <GitBranch className="icon-sm shrink-0" />
          <select
            value={activeProjectId ?? ''}
            onChange={(e) => setActiveProjectId(e.target.value)}
            aria-label={localize('com_workspace_open_button')}
            className="bg-surface-secondary border-border-medium text-text-primary max-w-64 truncate rounded-md border px-2 py-1 text-xs font-semibold"
          >
            {(projectsData?.projects ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
        </div>

        <Button
          size="icon"
          variant="ghost"
          aria-label={localize('com_workspace_close_button')}
          onClick={() => setOpen(false)}
        >
          <X className="icon-sm" />
        </Button>
      </div>

      {/* Navigation Tabs */}
      <div className="bg-surface-secondary border-border-light flex flex-wrap items-center gap-1 border-b px-3 py-2">
        {tabs.map((tab) => (
          <Button
            key={tab.id}
            size="sm"
            variant={activeTab === tab.id ? 'default' : 'ghost'}
            onClick={() => setActiveTab(tab.id)}
          >
            {tab.label}
          </Button>
        ))}
      </div>

      {/* Tab Body */}
      <div className="flex-1 overflow-y-auto p-4">
        {!project && (
          <div className="text-text-muted py-8 text-center text-xs">
            {localize('com_workspace_loading')}
          </div>
        )}
        {project && activeTab === 'branches' && (
          <BranchReviewPane
            project={project}
            conversationId={conversationId}
            activeLeafMessageId={activeLeafMessageId}
          />
        )}
        {project && activeTab === 'canvas' && (
          <Suspense fallback={<div role="status">{localize('com_workspace_loading')}</div>}>
            <CanvasEditor project={project} />
          </Suspense>
        )}
        {project && activeTab === 'arena' && <FaceOffMindMeldPanel project={project} />}
        {project && activeTab === 'provenance' && <ProvenanceInspectorPanel project={project} />}
        {project && activeTab === 'research' && <ResearchControlPanel project={project} />}
        {project && activeTab === 'transparency' && (
          <TransparencyTelemetryPanel project={project} />
        )}
        {activeTab === 'billing' && <BillingAndWalletPanel />}
      </div>
    </aside>
  );
}
