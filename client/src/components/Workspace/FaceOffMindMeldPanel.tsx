import { useState } from 'react';
import { useSetAtom } from 'jotai';
import { Swords, Sparkles } from 'lucide-react';
import { Button, Input, Textarea } from '@librechat/client';
import type { WorkspaceProjectDetailDto } from '~/data-provider';
import { activeWorkspaceTabAtom, draftBranchMergeMarkdownAtom } from '~/store/workspace';
import { useArenaEvaluateMutation } from '~/data-provider';
import { useLocalize } from '~/hooks';

export default function FaceOffMindMeldPanel({ project }: { project: WorkspaceProjectDetailDto }) {
  const localize = useLocalize();
  const setDraftMerge = useSetAtom(draftBranchMergeMarkdownAtom);
  const setActiveTab = useSetAtom(activeWorkspaceTabAtom);

  const [promptText, setPromptText] = useState(
    'Compare Vendor Alpha ($19 annual vs $29 monthly) against Vendor Beta ($35) on 3-year TCO and SSO.',
  );
  const [trackAModel, setTrackAModel] = useState('claude-sonnet-4-5');
  const [trackAText, setTrackAText] = useState(
    'Vendor Alpha on annual billing ($19/seat) saves 45% over Vendor Beta ($35/seat) and includes SAML 2.0 SSO at no extra charge.',
  );
  const [trackBModel, setTrackBModel] = useState('gpt-5');
  const [trackBText, setTrackBText] = useState(
    'For a 50-seat team over 36 months, Vendor Alpha annual totals $34,200 vs Vendor Beta at $63,000 (+SSO enterprise fee). Verify SOC 2 scope.',
  );

  const arenaMut = useArenaEvaluateMutation();

  const runEvaluation = (kind: 'FACE_OFF' | 'MIND_MELD') => {
    arenaMut.mutate({
      projectId: project.id,
      kind,
      promptText,
      candidates: [
        { trackId: 'A', modelName: trackAModel, responseText: trackAText },
        { trackId: 'B', modelName: trackBModel, responseText: trackBText },
      ],
    });
  };

  const result = arenaMut.data;

  return (
    <div className="flex flex-col gap-3">
      <div className="bg-surface-secondary border-border-light flex flex-col gap-2.5 rounded-lg border p-3">
        <span className="text-text-primary text-sm font-semibold">
          {localize('com_workspace_arena_heading')}
        </span>

        <Textarea
          rows={2}
          value={promptText}
          onChange={(e) => setPromptText(e.target.value)}
          placeholder={localize('com_workspace_arena_prompt_placeholder')}
        />

        <div className="grid grid-cols-1 gap-2">
          <div className="bg-surface-primary border-border-light flex flex-col gap-1.5 rounded-md border p-2">
            <Input
              value={trackAModel}
              onChange={(e) => setTrackAModel(e.target.value)}
              placeholder={localize('com_workspace_arena_prompt_placeholder')}
            />
            <Textarea
              rows={3}
              value={trackAText}
              onChange={(e) => setTrackAText(e.target.value)}
              placeholder={localize('com_workspace_arena_prompt_placeholder')}
            />
          </div>
          <div className="bg-surface-primary border-border-light flex flex-col gap-1.5 rounded-md border p-2">
            <Input
              value={trackBModel}
              onChange={(e) => setTrackBModel(e.target.value)}
              placeholder={localize('com_workspace_arena_prompt_placeholder')}
            />
            <Textarea
              rows={3}
              value={trackBText}
              onChange={(e) => setTrackBText(e.target.value)}
              placeholder={localize('com_workspace_arena_prompt_placeholder')}
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={arenaMut.isLoading}
            onClick={() => runEvaluation('FACE_OFF')}
          >
            <Swords className="icon-xs" />
            <span>{localize('com_workspace_arena_run_faceoff')}</span>
          </Button>
          <Button
            size="sm"
            disabled={arenaMut.isLoading}
            onClick={() => runEvaluation('MIND_MELD')}
          >
            <Sparkles className="icon-xs" />
            <span>{localize('com_workspace_arena_run_mindmeld')}</span>
          </Button>
        </div>
      </div>

      {result && (
        <div className="bg-surface-card border-border-medium flex flex-col gap-2 rounded-lg border p-3 text-xs">
          <div className="flex items-center justify-between">
            <span className="text-text-primary font-semibold">
              {result.evaluation.kind} ({result.judgeMode})
            </span>
            {result.evaluation.synthesizedMarkdown && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setDraftMerge(result.evaluation.synthesizedMarkdown ?? '');
                  setActiveTab('branches');
                }}
              >
                {localize('com_workspace_action_merge')}
              </Button>
            )}
          </div>

          {result.evaluation.scoresJson?.notice && (
            <div className="bg-status-warning-subtle text-status-warning-strong border-status-warning-border rounded-md border p-2">
              {result.evaluation.scoresJson.notice}
            </div>
          )}

          {result.evaluation.scoresJson?.rationale && (
            <p className="text-text-secondary">{result.evaluation.scoresJson.rationale}</p>
          )}

          {result.evaluation.synthesizedMarkdown && (
            <pre className="text-text-primary max-h-56 overflow-y-auto font-sans whitespace-pre-wrap">
              {result.evaluation.synthesizedMarkdown}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}
