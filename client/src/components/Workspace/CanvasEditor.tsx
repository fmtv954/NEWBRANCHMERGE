import { useMemo, useState } from 'react';
import { useSetAtom } from 'jotai';
import { BlockNoteView } from '@blocknote/shadcn';
import { BlockNoteSchema, defaultInlineContentSpecs } from '@blocknote/core';
import { createReactInlineContentSpec, useCreateBlockNote } from '@blocknote/react';
import '@blocknote/shadcn/style.css';
import { Button } from '@librechat/client';
import { parseMarkdownTableCells } from '@librechat/workspace-core';
import { FileDown, RefreshCw, ShieldCheck, AlertTriangle, Save } from 'lucide-react';
import type { WorkspaceProjectDetailDto } from '~/data-provider';
import {
  requestCanvasExport,
  useCreateDerivedDocumentMutation,
  useRefreshDerivedDocumentMutation,
  useSaveCanvasBlocksMutation,
} from '~/data-provider';
import { activeClaimInspectionAtom, activeWorkspaceTabAtom } from '~/store/workspace';
import { useLocalize } from '~/hooks';

/**
 * Compatibility Guardrail #1:
 * BlockNote `createReactBlockSpec` cannot wrap `TableCell`s. Instead, inline claim provenance
 * uses `createReactInlineContentSpec` (`citationBadge`) inside native paragraphs and table cells!
 */
const CitationBadgeSpec = createReactInlineContentSpec(
  {
    type: 'citationBadge',
    propSchema: {
      citationId: { default: '' },
      label: { default: '[1]' },
      status: { default: 'supported' },
    },
    content: 'none',
  },
  {
    render: (props) => {
      const status = props.inlineContent.props.status;
      const badgeTone =
        status === 'contradicted'
          ? 'bg-status-error-subtle text-status-error-strong border-status-error-border'
          : 'bg-status-success-subtle text-status-success-strong border-status-success-border';
      return (
        <span
          data-citation-id={props.inlineContent.props.citationId}
          className={`mx-0.5 inline-flex cursor-pointer items-center rounded-sm border px-1 text-xs font-semibold ${badgeTone}`}
        >
          {props.inlineContent.props.label}
        </span>
      );
    },
  },
);

const workspaceCanvasSchema = BlockNoteSchema.create({
  inlineContentSpecs: {
    ...defaultInlineContentSpecs,
    citationBadge: CitationBadgeSpec,
  },
});

async function triggerCanvasExportDownload(
  canvasId: string,
  format: 'docx' | 'pdf' | 'markdown',
): Promise<void> {
  const blob = await requestCanvasExport(canvasId, format);
  const ext = format === 'markdown' ? 'md' : format;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `deliverable.${ext}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export default function CanvasEditor({ project }: { project: WorkspaceProjectDetailDto }) {
  const localize = useLocalize();
  const [exportFailed, setExportFailed] = useState(false);
  const setClaimInspection = useSetAtom(activeClaimInspectionAtom);
  const setActiveTab = useSetAtom(activeWorkspaceTabAtom);

  const saveCanvasMut = useSaveCanvasBlocksMutation();
  const createDerivedMut = useCreateDerivedDocumentMutation();
  const refreshDerivedMut = useRefreshDerivedDocumentMutation();

  const canvas = project.canvases[0] ?? null;

  const initialBlocks = useMemo(() => {
    if (!canvas || canvas.blocks.length === 0) {
      return undefined;
    }
    const nonTableBlocks = canvas.blocks
      .filter((b) => b.blockType !== 'table')
      .map((b) => ({
        id: b.stableBlockId,
        type: (b.blockType === 'heading' ? 'heading' : 'paragraph') as 'heading' | 'paragraph',
        content: b.canonicalText,
      }));
    return nonTableBlocks.length > 0 ? nonTableBlocks : undefined;
  }, [canvas]);

  const editor = useCreateBlockNote({
    schema: workspaceCanvasSchema,
    initialContent: initialBlocks,
  });

  if (!canvas) {
    return null;
  }

  const tableBlocks = canvas.blocks.filter((b) => b.blockType === 'table');

  const handleExport = async (format: 'docx' | 'pdf' | 'markdown') => {
    setExportFailed(false);
    try {
      await triggerCanvasExportDownload(canvas.id, format);
    } catch {
      setExportFailed(true);
    }
  };

  const handleSaveEditorBlocks = () => {
    const docBlocks = editor.document.map((b, idx) => {
      const inlineArr = Array.isArray(b.content) ? b.content : [];
      const text = inlineArr
        .map((item) =>
          typeof item === 'object' && item !== null && 'text' in item
            ? String((item as { text?: string }).text ?? '')
            : '',
        )
        .join('');
      return {
        stableBlockId: b.id || `editor_blk_${idx}`,
        blockType: b.type === 'heading' ? 'heading' : 'paragraph',
        orderIndex: idx,
        canonicalText: text,
        contentJson: b,
      };
    });

    // Preserve structured table blocks alongside rich BlockNote blocks
    const preservedTables = tableBlocks.map((tb, tIdx) => ({
      stableBlockId: tb.stableBlockId,
      blockType: 'table',
      orderIndex: docBlocks.length + tIdx,
      canonicalText: tb.canonicalText,
      tableCellsJson: tb.tableCellsJson,
    }));

    saveCanvasMut.mutate({
      projectId: project.id,
      canvasId: canvas.id,
      contentSnapshotJson: editor.document,
      blocks: [...docBlocks, ...preservedTables],
    });
  };

  return (
    <div className="flex flex-col gap-4">
      {/* Toolbar: Save + Open-Source Deliverable Exports ($0 commercial license) */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-text-primary text-sm font-semibold">
          {localize('com_workspace_canvas_title_version', {
            title: canvas.title,
            version: canvas.version,
          })}
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button size="sm" onClick={handleSaveEditorBlocks} disabled={saveCanvasMut.isLoading}>
            <Save className="icon-xs" />
            <span>{localize('com_workspace_canvas_save')}</span>
          </Button>
          <Button size="sm" variant="outline" onClick={() => void handleExport('docx')}>
            <FileDown className="icon-xs" />
            <span>{localize('com_workspace_canvas_export_docx')}</span>
          </Button>
          <Button size="sm" variant="outline" onClick={() => void handleExport('pdf')}>
            {localize('com_workspace_canvas_export_pdf')}
          </Button>
          <Button size="sm" variant="outline" onClick={() => void handleExport('markdown')}>
            {localize('com_workspace_canvas_export_md')}
          </Button>
        </div>
      </div>

      {exportFailed && (
        <p role="alert" className="text-status-error-strong text-xs">
          {localize('com_workspace_canvas_export_failed')}
        </p>
      )}

      {/* BlockNote MPL-2.0 Rich Editor */}
      <div className="bg-surface-primary border-border-medium rounded-lg border p-2">
        <BlockNoteView editor={editor} />
      </div>

      {/* Interactive Cell-Level Provenance Tables */}
      {tableBlocks.map((tb) => {
        const parsed = parseMarkdownTableCells(tb.canonicalText);
        if (!parsed) {
          return null;
        }
        return (
          <div
            key={tb.id}
            className="bg-surface-card border-border-light flex flex-col gap-2 rounded-lg border p-3"
          >
            <div className="flex items-center justify-between text-xs">
              <span className="text-text-secondary font-semibold">
                {localize('com_workspace_canvas_matrix_provenance')}
              </span>
              <span className="text-text-muted">
                {localize('com_workspace_canvas_linked_sources', {
                  count: tb.evidenceLinks?.length ?? 0,
                })}
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="bg-surface-secondary border-border-light border-b">
                    {parsed.headers.map((h, cIdx) => (
                      <th key={cIdx} className="text-text-primary px-2.5 py-1.5 font-semibold">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {parsed.rows.map((row, rIdx) => (
                    <tr key={rIdx} className="border-border-light border-b">
                      {parsed.headers.map((_, cIdx) => {
                        const cellPath = `r${rIdx}c${cIdx}`;
                        const cellLinks =
                          tb.evidenceLinks?.filter((lnk) => lnk.cellPath === cellPath) ?? [];
                        return (
                          <td
                            key={cIdx}
                            onClick={() => {
                              setClaimInspection({ blockId: tb.id, cellPath });
                              setActiveTab('provenance');
                            }}
                            className="hover:bg-surface-hover text-text-primary cursor-pointer px-2.5 py-1.5"
                          >
                            <div className="flex items-center gap-1">
                              <span>{row[cIdx] ?? ''}</span>
                              {cellLinks.length > 0 && (
                                <span className="bg-status-success-subtle text-status-success-strong border-status-success-border inline-flex items-center gap-0.5 rounded-sm border px-1 text-xs">
                                  <ShieldCheck className="icon-xs" />
                                  {cellLinks.length}
                                </span>
                              )}
                            </div>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        );
      })}

      {/* Derived Deliverable Documents & Stale Section Refresh */}
      <div className="bg-surface-secondary border-border-light flex flex-col gap-2 rounded-lg border p-3">
        <div className="flex items-center justify-between">
          <span className="text-text-primary text-xs font-semibold">
            {localize('com_workspace_derived_templates')}
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={createDerivedMut.isLoading}
            onClick={() =>
              createDerivedMut.mutate({
                projectId: project.id,
                canvasId: canvas.id,
                title: localize('com_workspace_derived_default_title', { title: project.title }),
                templateKind: 'executive_brief',
              })
            }
          >
            {localize('com_workspace_derived_create')}
          </Button>
        </div>

        {project.derivedDocuments.map((doc) => {
          const isStale = doc.staleSectionIds.length > 0;
          return (
            <div
              key={doc.id}
              className="bg-surface-primary border-border-light flex flex-col gap-1.5 rounded-md border p-2.5 text-xs"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-text-primary font-medium">{doc.title}</span>
                {isStale && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={refreshDerivedMut.isLoading}
                    onClick={() =>
                      refreshDerivedMut.mutate({ docId: doc.id, projectId: project.id })
                    }
                  >
                    <AlertTriangle className="icon-xs" />
                    <RefreshCw className="icon-xs" />
                    <span>{localize('com_workspace_derived_refresh')}</span>
                  </Button>
                )}
              </div>
              <pre className="text-text-secondary max-h-32 overflow-y-auto font-sans text-xs whitespace-pre-wrap">
                {doc.markdownContent}
              </pre>
            </div>
          );
        })}
      </div>
    </div>
  );
}
