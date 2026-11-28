import { useState } from 'react';
import * as Ariakit from '@ariakit/react';
import { Check, ChevronDown, UserCheck } from 'lucide-react';
import { WORKSPACE_SYSTEM_PERSONAS, findSystemPersona } from '@librechat/workspace-core';
import { useLocalize } from '~/hooks';

export interface PersonaPickerProps {
  selectedPersonaId: string;
  onSelectPersona: (personaId: string, systemPrompt: string) => void;
}

export function PersonaPicker({ selectedPersonaId, onSelectPersona }: PersonaPickerProps) {
  const localize = useLocalize();
  const [open, setOpen] = useState(false);
  const current = findSystemPersona(selectedPersonaId);

  return (
    <Ariakit.PopoverProvider open={open} setOpen={setOpen} placement="top-start">
      <Ariakit.PopoverDisclosure
        aria-label={localize('com_workspace_persona_label')}
        className="bg-surface-secondary border-border-light text-text-secondary hover:bg-surface-hover hover:text-text-primary inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors"
      >
        <UserCheck className="size-3.5 shrink-0" />
        <span className="max-w-32 truncate">{current.name}</span>
        <ChevronDown className="size-3 shrink-0" />
      </Ariakit.PopoverDisclosure>

      <Ariakit.Popover
        gutter={8}
        flip
        portal
        className="bg-surface-popover border-border-medium text-text-primary z-50 flex max-h-72 w-80 flex-col gap-1 overflow-y-auto rounded-xl border p-2 shadow-xl"
      >
        {WORKSPACE_SYSTEM_PERSONAS.map((persona) => {
          const active = persona.id === current.id;
          return (
            <button
              key={persona.id}
              type="button"
              onClick={() => {
                onSelectPersona(persona.id, persona.systemPrompt);
                setOpen(false);
              }}
              className={`hover:bg-surface-hover flex items-start justify-between gap-2 rounded-lg p-2 text-left transition-colors ${
                active ? 'bg-surface-secondary' : ''
              }`}
            >
              <div className="flex flex-col">
                <span className="text-xs font-semibold">{persona.name}</span>
                <span className="text-text-secondary text-xs">{persona.tagline}</span>
              </div>
              {active && <Check className="text-status-success-strong mt-0.5 size-3.5 shrink-0" />}
            </button>
          );
        })}
      </Ariakit.Popover>
    </Ariakit.PopoverProvider>
  );
}
