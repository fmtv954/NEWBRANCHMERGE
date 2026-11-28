import { useState } from 'react';
import { useAtom } from 'jotai';
import { Button, Input, Textarea } from '@librechat/client';
import { ShieldCheck, AlertOctagon, PlusCircle, Activity } from 'lucide-react';
import type { WorkspaceProjectDetailDto } from '~/data-provider';
import {
  useCanvasProvenanceQuery,
  useCreateEvidenceMutation,
  useWorkspaceTransparencyQuery,
} from '~/data-provider';
import { activeClaimInspectionAtom } from '~/store/workspace';
import { useLocalize } from '~/hooks';

export function ProvenanceInspectorPanel({ project }: { project: WorkspaceProjectDetailDto }) {
  const localize = useLocalize();
  const [inspection] = useAtom(activeClaimInspectionAtom);
  const canvas = project.canvases[0] ?? null;
  const { data: provenance } = useCanvasProvenanceQuery(canvas?.id ?? null);
  const createEvidenceMut = useCreateEvidenceMutation();

  const [title, setTitle] = useState('');
  const [url, setUrl] = useState('');
  const [excerpt, setExcerpt] = useState('');
  const [relationship, setRelationship] = useState<'supports' | 'contradicts'>('supports');

  const handleAddEvidence = async () => {
    if (!title.trim() || !excerpt.trim()) {
      return;
    }
    await createEvidenceMut.mutateAsync({
      projectId: project.id,
      canvasId: canvas?.id,
      title: title.trim(),
      ...(url.trim() ? { url: url.trim() } : {}),
      excerpt: excerpt.trim(),
      supportStatus: relationship === 'contradicts' ? 'contradicted' : 'supported',
      attachToCanvasBlockId: inspection?.blockId ?? canvas?.blocks[0]?.id,
      cellPath: inspection?.cellPath ?? undefined,
      relationship,
    });
    setTitle('');
    setUrl('');
    setExcerpt('');
  };

  return (
    <div className="flex flex-col gap-4">
      {/* Add Supporting or Contradicting Evidence */}
      <div className="bg-surface-secondary border-border-light flex flex-col gap-2 rounded-lg border p-3">
        <div className="text-text-primary flex items-center justify-between text-xs font-semibold">
          <span>{localize('com_workspace_evidence_attach_claim')}</span>
          {inspection && (
            <span className="text-text-secondary">
              {inspection.cellPath
                ? localize('com_workspace_evidence_target_cell', { cell: inspection.cellPath })
                : localize('com_workspace_evidence_target_block')}
            </span>
          )}
        </div>
        <Input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={localize('com_workspace_evidence_title_placeholder')}
        />
        <Input
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder={localize('com_workspace_evidence_url_placeholder')}
        />
        <Textarea
          rows={2}
          value={excerpt}
          onChange={(e) => setExcerpt(e.target.value)}
          placeholder={localize('com_workspace_evidence_excerpt_placeholder')}
        />
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1">
            <Button
              size="sm"
              variant={relationship === 'supports' ? 'default' : 'outline'}
              onClick={() => setRelationship('supports')}
            >
              {localize('com_workspace_evidence_supports')}{' '}
            </Button>
            <Button
              size="sm"
              variant={relationship === 'contradicts' ? 'default' : 'outline'}
              onClick={() => setRelationship('contradicts')}
            >
              {localize('com_workspace_evidence_contradicts')}{' '}
            </Button>
          </div>
          <Button
            size="sm"
            onClick={handleAddEvidence}
            disabled={!title.trim() || !excerpt.trim() || createEvidenceMut.isLoading}
          >
            <PlusCircle className="icon-xs" />
            <span>{localize('com_workspace_evidence_add')}</span>
          </Button>
        </div>
      </div>

      {/* Provenance Blocks & Conflict / Freshness Policy Cards */}
      <div className="flex flex-col gap-2.5">
        {(provenance?.blocks ?? []).map((blk) => (
          <div
            key={blk.blockId}
            className="bg-surface-card border-border-light flex flex-col gap-2 rounded-lg border p-3 text-xs"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-text-primary truncate font-semibold">
                {localize('com_workspace_evidence_independent_sources', {
                  blockType: blk.blockType.toUpperCase(),
                  count: blk.corroboratedSourcesCount,
                })}
              </span>
              {blk.hasConflict && (
                <span className="bg-status-error-subtle text-status-error-strong border-status-error-border inline-flex items-center gap-1 rounded-sm border px-1.5 py-0.5">
                  <AlertOctagon className="icon-xs" />
                  {localize('com_workspace_evidence_conflict_visible')}
                </span>
              )}
            </div>

            {blk.claims.map((claim) => (
              <div
                key={claim.linkId}
                className="bg-surface-secondary border-border-light flex flex-col gap-1 rounded-md border p-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-text-primary flex items-center gap-1 font-medium">
                    <ShieldCheck className="icon-xs" />
                    {claim.evidence.title}
                  </span>
                  <span className="text-text-muted">
                    {claim.cellPath ? `Cell ${claim.cellPath} · ` : ''}
                    {claim.evidence.freshness}
                  </span>
                </div>
                <p className="text-text-secondary">&ldquo;{claim.evidence.excerpt}&rdquo;</p>
                {claim.evidence.url && (
                  <a
                    href={claim.evidence.url}
                    target="_blank"
                    rel="noreferrer"
                    className="text-link truncate underline"
                  >
                    {claim.evidence.url}
                  </a>
                )}
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

export function TransparencyTelemetryPanel({ project }: { project: WorkspaceProjectDetailDto }) {
  const localize = useLocalize();
  const { data } = useWorkspaceTransparencyQuery(project.id);

  return (
    <div className="flex flex-col gap-4 text-xs">
      <div className="bg-surface-secondary border-border-light flex flex-col gap-2 rounded-lg border p-3">
        <div className="text-text-primary flex items-center gap-1.5 text-sm font-semibold">
          <Activity className="icon-sm" />
          <span>{localize('com_workspace_telemetry_context')}</span>
        </div>
        {(data?.branches ?? []).map((b) => (
          <div
            key={b.id}
            className="bg-surface-primary border-border-light flex flex-col gap-1 rounded-md border p-2"
          >
            <div className="flex items-center justify-between font-medium">
              <span className="text-text-primary">{b.title}</span>
              <span className="text-status-success-strong">
                {localize('com_workspace_telemetry_savings', {
                  savings: b.contextTelemetry?.estimatedSavingsPct ?? 0,
                })}
              </span>
            </div>
            <span className="text-text-secondary">
              {localize('com_workspace_telemetry_model_context', {
                model: b.modelName ?? localize('com_workspace_telemetry_default_model'),
                strategy: b.contextTelemetry?.strategy ?? 'short_verbatim',
                effective: b.contextTelemetry?.estimatedEffectiveBilledTokens ?? 0,
                raw: b.contextTelemetry?.rawMainTokens ?? 0,
              })}
            </span>
          </div>
        ))}
      </div>

      <div className="bg-surface-secondary border-border-light flex flex-col gap-2 rounded-lg border p-3">
        <span className="text-text-primary text-sm font-semibold">
          {localize('com_workspace_telemetry_search_runs')}
        </span>
        {(data?.researchRuns ?? []).length === 0 && (
          <span className="text-text-muted">
            {localize('com_workspace_telemetry_no_search_runs')}
          </span>
        )}
        {(data?.researchRuns ?? []).map((run) => {
          const chargedUsd = (Number(run.totalChargedMicros) / 1_000_000).toFixed(4);
          return (
            <div
              key={run.id}
              className="bg-surface-primary border-border-light flex flex-col gap-1 rounded-md border p-2"
            >
              <div className="flex items-center justify-between font-medium">
                <span className="text-text-primary truncate">{run.queryText}</span>
                <span className="text-text-secondary">${chargedUsd}</span>
              </div>
              <span className="text-text-muted">
                {localize('com_workspace_telemetry_route_summary', {
                  route: run.billingRoute,
                  used: run.loopOperationsUsed,
                  max: run.maxLoopOperations,
                  engines:
                    run.enginesUsed.join(', ') || localize('com_workspace_telemetry_local_engine'),
                })}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
