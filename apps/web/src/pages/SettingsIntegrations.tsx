import { useWorkspace } from '@/data/workspace';
import { desktop } from '@/lib/desktop';
import { AiAccounts } from '@/components/agents/AiAccounts';
import { RepositorySettings } from './SettingsRepositories';

export function IntegrationSettings() {
  const ws = useWorkspace();
  return (
    <div>
      <h1 className="mb-6 text-xl font-semibold">Integrations</h1>
      {ws.can('agents.manage') && <RepositorySettings />}
      {(ws.can('agents.manage') || desktop) && <AiAccounts />}
    </div>
  );
}
