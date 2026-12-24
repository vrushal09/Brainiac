import { statusKey, workspaceStatuses, type IssueFilter, type WorkflowStatus } from '@brainiac/domain';
import { StatusIcon } from '../ui/icons';

/** The workspace's statuses as filter choices: the same names, icons and colors as the board. */
export const statusOptions = (statuses: WorkflowStatus[]) =>
  workspaceStatuses(statuses).map((s) => ({ value: statusKey(s), label: s.name, icon: <StatusIcon category={s.category} color={s.color} /> }));

/** The choices a filter has on, including a view saved by category before. */
export const selectedStatuses = (statuses: WorkflowStatus[], f: IssueFilter) =>
  [...new Set(statuses.filter((s) => f.statusIds?.includes(s.id) || f.statusCategories?.includes(s.category)).map(statusKey))];

/** Every project's copy of each chosen status. */
export const statusIdsFor = (statuses: WorkflowStatus[], keys: string[]) =>
  statuses.filter((s) => keys.includes(statusKey(s))).map((s) => s.id);
