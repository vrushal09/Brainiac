import { useState } from 'react';
import { Link } from 'react-router';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import type { Issue } from '@brainiac/domain';
import { useWorkspace } from '@/data/workspace';
import { cn, today } from '@/lib/utils';
import { Button } from '../ui/Button';
import { StatusIcon } from '../ui/icons';
import { bucketByDueDate, dateOnly, dateTime, monthDays } from './CalendarDates';

const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const monthFormat = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });
const dayFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'long', timeZone: 'UTC' });

export function Calendar({ issues }: { issues: Issue[] }) {
  const ws = useWorkspace();
  const day = today();
  const [month, setMonth] = useState(day.slice(0, 7));
  const dates = monthDays(month);
  const buckets = bucketByDueDate(issues, dates);
  const hasDueDates = issues.some((issue) => issue.dueDate?.startsWith(month));
  const move = (delta: number) => {
    const date = new Date(dateTime(`${month}-01`));
    date.setUTCMonth(date.getUTCMonth() + delta);
    setMonth(dateOnly(date).slice(0, 7));
  };

  return (
    <section aria-label="Issue calendar" className="flex h-full flex-col overflow-hidden">
      <div className="flex h-10 shrink-0 items-center gap-1 border-b bg-panel px-4">
        <CalendarDays size={14} className="mr-1 text-fg-muted" />
        <h2 className="text-sm font-semibold" aria-live="polite">{monthFormat.format(dateTime(`${month}-01`))}</h2>
        <div className="ml-auto flex items-center gap-0.5">
          <Button variant="ghost" size="icon" aria-label="Previous month" onClick={() => move(-1)}><ChevronLeft size={15} /></Button>
          <Button variant="ghost" onClick={() => setMonth(day.slice(0, 7))}>Today</Button>
          <Button variant="ghost" size="icon" aria-label="Next month" onClick={() => move(1)}><ChevronRight size={15} /></Button>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="min-w-[42rem]">
          <div className="sticky top-0 z-10 grid grid-cols-7 border-b bg-bg-subtle text-xs font-medium text-fg-muted">
            {weekdays.map((weekday) => <div key={weekday} className="border-r px-2 py-1.5 last:border-r-0">{weekday}</div>)}
          </div>
          <div className="grid grid-cols-7">
            {dates.map((date) => {
              const isToday = date === day;
              const inMonth = date.startsWith(month);
              return (
                <div key={date} className={cn('min-h-20 min-w-0 border-r border-b p-1 [&:nth-child(7n)]:border-r-0', !inMonth && 'bg-bg-subtle')}>
                  <time dateTime={date} aria-current={isToday ? 'date' : undefined} aria-label={dayFormat.format(dateTime(date))}
                    className={cn('mb-1 inline-flex h-5 min-w-5 items-center justify-center rounded-sm text-xs tabular-nums',
                      isToday ? 'bg-accent text-accent-fg' : inMonth ? 'text-fg-muted' : 'text-fg-subtle')}>
                    {Number(date.slice(-2))}
                  </time>
                  <div className="max-h-21 space-y-0.5 overflow-y-auto">
                    {buckets.get(date)?.map((issue) => (
                      <Link key={issue.id} title={`${issue.identifier} ${issue.title}`} to={`/${ws.workspace.id}/issue/${issue.identifier}`}
                        className="flex min-w-0 items-center gap-1 rounded-sm bg-panel px-1 py-0.5 text-xs hover:bg-hover focus-visible:-outline-offset-2">
                        <StatusIcon category={issue.statusCategory} color={ws.statusById.get(issue.statusId)?.color ?? 'var(--brainiac-fg-muted)'} size={12} />
                        <span className="shrink-0 font-mono text-fg-muted">{issue.identifier}</span>
                        <span className="truncate">{issue.title}</span>
                      </Link>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
          {!hasDueDates && <p className="px-4 py-2 text-sm text-fg-muted">No issues due this month.</p>}
        </div>
      </div>
    </section>
  );
}
