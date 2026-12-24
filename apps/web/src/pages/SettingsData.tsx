import { useRef, useState } from 'react';
import { Link } from 'react-router';
import { Download, FileUp, Loader2, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { slugSchema } from '@brainiac/domain';
import { useWorkspace } from '@/data/workspace';
import { download, rest, restJson } from '@/lib/rest';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/Button';
import { Field, inputCls } from '@/components/ui/misc';

/** Settings → Import & export. Thin client over the REST portability API (docs/IMPORT_EXPORT.md). */

interface Report {
  dryRun: boolean;
  rows: number;
  imported: number;
  errors: number;
  warnings: number;
  diagnostics: { row: number; level: 'error' | 'warning'; code: string }[];
  workspaceId?: string;
}
interface Manifest { format: string; version: number; workspace: unknown; collections: string[] }

const MAX_BYTES = 16 * 1024 * 1024;
const card = 'rounded-lg border border-border bg-elevated p-5';
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const today = () => new Date().toISOString().slice(0, 10);

export function DataSettings() {
  const ws = useWorkspace();
  return (
    <>
      <div className="mb-6">
        <h1 className="text-xl font-semibold">Import & export</h1>
        <p className="mt-1 text-sm text-fg-muted">
          Back up this workspace, move issues in from Linear, Jira or a spreadsheet, or restore a backup into a new workspace.
        </p>
      </div>
      {ws.isAdmin ? (
        <div className="space-y-5">
          <Backup />
          <CsvExport />
          <IssueImport />
          <Restore />
        </div>
      ) : (
        <IssueImport />
      )}
    </>
  );
}

function Backup() {
  const ws = useWorkspace();
  const [progress, setProgress] = useState<string | null>(null);
  const run = async () => {
    const base = `/workspaces/${ws.workspace.id}/export`;
    try {
      setProgress('Reading manifest…');
      const manifest = await restJson<Manifest>(`${base}/manifest`);
      const collections: Record<string, unknown[]> = {};
      let total = 0;
      for (const name of manifest.collections) {
        const rows: unknown[] = [];
        let cursor: string | undefined;
        do {
          const res = await rest(`${base}?collection=${name}&limit=500${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
          const page = (await res.json()) as { data: unknown[]; nextCursor?: string };
          rows.push(...page.data);
          cursor = page.nextCursor;
          setProgress(`Exporting ${name}… ${(total + rows.length).toLocaleString()} records`);
        } while (cursor);
        collections[name] = rows;
        total += rows.length;
      }
      const backup = { format: manifest.format, version: manifest.version, workspace: manifest.workspace, collections };
      download(`brainiac-backup-${ws.workspace.slug}-${today()}.json`, JSON.stringify(backup), 'application/json');
      toast.success(`Backup downloaded (${total.toLocaleString()} records)`);
    } catch (e) {
      toast.error(`Backup failed: ${message(e)}`);
    } finally {
      setProgress(null);
    }
  };
  return (
    <section className={card} aria-labelledby="backup-h">
      <h2 id="backup-h" className="font-medium">Workspace backup</h2>
      <p className="mt-1 text-sm text-fg-muted">
        A JSON file with teams, statuses, labels, members, projects, cycles, issues, comments, documents and views,
        including private teams and projects. Store it where only workspace admins can reach it.
      </p>
      <div className="mt-4 flex items-center gap-3">
        <Button variant="primary" onClick={run} disabled={!!progress}>
          {progress ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}Download backup
        </Button>
        {progress && <span role="status" className="text-sm text-fg-muted">{progress}</span>}
      </div>
    </section>
  );
}

function CsvExport() {
  const ws = useWorkspace();
  const [busy, setBusy] = useState<string | null>(null);
  const run = async () => {
    try {
      let csv = '';
      let cursor: string | null = null;
      let pages = 0;
      do {
        const res = await rest(`/workspaces/${ws.workspace.id}/export/issues.csv?limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
        const text = await res.text();
        // Keep the header from the first page only; the header row never contains line breaks.
        csv += pages === 0 ? text : text.slice(text.indexOf('\r\n') + 2);
        cursor = res.headers.get('X-Brainiac-Next-Cursor');
        pages++;
        setBusy(`Exporting… page ${pages}`);
      } while (cursor);
      download(`brainiac-issues-${ws.workspace.slug}-${today()}.csv`, csv, 'text/csv');
    } catch (e) {
      toast.error(`Export failed: ${message(e)}`);
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className={card} aria-labelledby="csv-h">
      <h2 id="csv-h" className="font-medium">Issues as CSV</h2>
      <p className="mt-1 text-sm text-fg-muted">Every issue with status, priority, assignee email, labels, due date and estimate. Cells that a spreadsheet would run as formulas are escaped.</p>
      <div className="mt-4 flex items-center gap-3">
        <Button onClick={run} disabled={!!busy}>{busy ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}Download CSV</Button>
        {busy && <span role="status" className="text-sm text-fg-muted">{busy}</span>}
      </div>
    </section>
  );
}

function FilePicker({ accept, file, onFile, label }: { accept: string; file: File | null; onFile: (f: File | null) => void; label: string }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="flex items-center gap-3">
      <input ref={input} type="file" accept={accept} className="sr-only" aria-label={label}
        onChange={(e) => onFile(e.target.files?.[0] ?? null)} />
      <Button type="button" onClick={() => input.current?.click()}><FileUp size={14} />{file ? 'Change file' : 'Choose file'}</Button>
      <span className="truncate text-sm text-fg-muted">{file ? `${file.name} · ${Math.max(1, Math.round(file.size / 1024)).toLocaleString()} KB` : 'No file chosen'}</span>
    </div>
  );
}

function ReportView({ report }: { report: Report }) {
  const ok = report.errors === 0;
  return (
    <div role="status" className={cn('mt-4 rounded-md border p-3 text-sm', ok ? 'border-border bg-bg-subtle' : 'border-danger/40 bg-danger/5')}>
      <p className="font-medium">
        {report.dryRun
          ? ok ? `Ready: ${report.rows.toLocaleString()} records can be imported.` : `${report.errors} error${report.errors === 1 ? '' : 's'} — nothing was imported.`
          : `Imported ${report.imported.toLocaleString()} of ${report.rows.toLocaleString()} records.`}
        {report.warnings > 0 && ` ${report.warnings} warning${report.warnings === 1 ? '' : 's'}.`}
      </p>
      {report.diagnostics.length > 0 && (
        <ul className="mt-2 max-h-48 space-y-0.5 overflow-y-auto font-mono text-xs">
          {report.diagnostics.map((d, i) => (
            <li key={i} className={d.level === 'error' ? 'text-danger' : 'text-fg-muted'}>
              {d.row > 0 ? `Row ${d.row}: ` : ''}{d.code.replace(/[-_]/g, ' ')}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const SOURCES = [
  { value: 'csv', label: 'Brainiac or spreadsheet CSV' },
  { value: 'linear', label: 'Linear CSV export' },
  { value: 'jira', label: 'Jira CSV export' },
] as const;

function IssueImport() {
  const ws = useWorkspace();
  const teams = ws.teams;
  const [source, setSource] = useState<(typeof SOURCES)[number]['value']>('csv');
  const [teamId, setTeamId] = useState(teams[0]?.id ?? '');
  const [file, setFile] = useState<File | null>(null);
  const [brainiacExport, setBrainiacExport] = useState(true);
  const [report, setReport] = useState<Report | null>(null);
  const [busy, setBusy] = useState(false);
  // One idempotency key per chosen file, so an interrupted import can be retried safely.
  const key = useRef<string | null>(null);
  const choose = (f: File | null) => { setFile(f); setReport(null); key.current = f ? crypto.randomUUID() : null; };

  const submit = async (dryRun: boolean) => {
    if (!file || !teamId) return;
    if (file.size > MAX_BYTES) return toast.error('Files over 16 MB must be split; keep the header row in each part.');
    setBusy(true);
    try {
      const body = { teamId, csv: await file.text(), dryRun, ...(source === 'csv' && brainiacExport ? { escapedFormulas: true } : {}) };
      const result = await restJson<Report>(`/workspaces/${ws.workspace.id}/import/${source}`, {
        method: 'POST', body, idempotencyKey: dryRun ? undefined : key.current!,
      });
      setReport(result);
      if (!dryRun) toast.success(`Imported ${result.imported} issues`);
    } catch (e) {
      toast.error(`Import failed: ${message(e)}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className={card} aria-labelledby="import-h">
      <h2 id="import-h" className="font-medium">Import issues</h2>
      <p className="mt-1 text-sm text-fg-muted">
        Columns: title (required), description, status, priority, assignee email, labels, due date, estimate. Up to 5,000 rows per file.
        Check the file first; nothing is written until you import.
      </p>
      <div className="mt-4 grid grid-cols-2 gap-3">
        <Field label="Source">
          <select className={inputCls} value={source} onChange={(e) => { setSource(e.target.value as typeof source); setReport(null); }}>
            {SOURCES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
          </select>
        </Field>
        {!ws.singleTeam && (
        <Field label="Into project">
          <select className={inputCls} value={teamId} onChange={(e) => { setTeamId(e.target.value); setReport(null); }}>
            {teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </Field>
        )}
      </div>
      <div className="mt-3"><FilePicker accept=".csv,text/csv" file={file} onFile={choose} label="CSV file to import" /></div>
      {source === 'csv' && (
        <label className="mt-3 flex items-center gap-2 text-sm text-fg-muted">
          <input type="checkbox" className="accent-[var(--brainiac-accent)]" checked={brainiacExport} onChange={(e) => setBrainiacExport(e.target.checked)} />
          This file is an unmodified Brainiac export (restore escaped formula cells)
        </label>
      )}
      <div className="mt-4 flex gap-2">
        <Button onClick={() => submit(true)} disabled={!file || !teamId || busy}>Check file</Button>
        <Button variant="primary" onClick={() => submit(false)} disabled={!file || !teamId || busy || !report?.dryRun || report.errors > 0}>
          {busy ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />}Import {report?.dryRun && report.errors === 0 ? `${report.rows.toLocaleString()} issues` : ''}
        </Button>
      </div>
      {report && <ReportView report={report} />}
    </section>
  );
}

function Restore() {
  const ws = useWorkspace();
  const [file, setFile] = useState<File | null>(null);
  const [slug, setSlug] = useState('');
  const [report, setReport] = useState<Report | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef<string | null>(null);
  const choose = (f: File | null) => { setFile(f); setReport(null); key.current = f ? crypto.randomUUID() : null; };

  const submit = async (dryRun: boolean) => {
    if (!file) return;
    if (file.size > MAX_BYTES) return toast.error('Backups over 16 MB can’t be restored from the browser.');
    setBusy(true);
    try {
      let backup: unknown;
      try { backup = JSON.parse(await file.text()); } catch { throw new Error('This file is not valid JSON'); }
      const result = await restJson<Report>(`/workspaces/${ws.workspace.id}/import/json`, {
        method: 'POST', body: { backup, dryRun, newWorkspace: { slug } }, idempotencyKey: dryRun ? undefined : key.current!,
      });
      setReport(result);
    } catch (e) {
      toast.error(`Restore failed: ${message(e)}`);
    } finally {
      setBusy(false);
    }
  };
  const slugOk = slugSchema.safeParse(slug).success;
  return (
    <section className={card} aria-labelledby="restore-h">
      <h2 id="restore-h" className="font-medium">Restore a backup</h2>
      <p className="mt-1 text-sm text-fg-muted">
        Restores a Brainiac backup into a new workspace with you as its only owner. This workspace is not changed. Up to 5,000 records and 16 MB.
      </p>
      <div className="mt-4 space-y-3">
        <FilePicker accept=".json,application/json" file={file} onFile={choose} label="Backup file to restore" />
        <Field label="New workspace URL slug">
          <input className={inputCls} value={slug} onChange={(e) => { setSlug(e.target.value.toLowerCase()); setReport(null); }} placeholder="acme-restored" />
        </Field>
      </div>
      <div className="mt-4 flex gap-2">
        <Button onClick={() => submit(true)} disabled={!file || !slugOk || busy}>Check backup</Button>
        <Button variant="primary" onClick={() => submit(false)} disabled={!file || !slugOk || busy || !report?.dryRun || report.errors > 0}>
          {busy ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />}Restore
        </Button>
      </div>
      {report && <ReportView report={report} />}
      {report && !report.dryRun && report.workspaceId && (
        <p className="mt-3 text-sm"><Link className="text-accent-text underline" to={`/${report.workspaceId}`}>Open the restored workspace</Link></p>
      )}
    </section>
  );
}
