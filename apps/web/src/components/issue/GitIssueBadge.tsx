import type { Issue } from '@brainiac/domain';
import { GitLogo } from '../ui/BrandIcons';

/**
 * Git icon for tasks synced from GitHub Issues; nothing for ordinary tasks.
 * When `link` is true (e.g. on the issue detail page), renders a clickable link to the GitHub issue.
 */
export function GitIssueBadge({ issue, size = 13, link = false }: { issue: Pick<Issue, 'githubIssue'>; size?: number; link?: boolean }) {
  const gh = issue.githubIssue;
  if (!gh) return null;
  const label = `GitHub issue #${gh.number} (${gh.repo})`;
  if (link) {
    return (
      <a
        href={gh.url}
        target="_blank"
        rel="noopener noreferrer"
        title={label}
        aria-label={label}
        className="inline-flex shrink-0 items-center gap-1 rounded border border-border bg-bg-subtle px-1.5 py-0.5 font-mono text-xs text-fg-muted transition-colors hover:border-border-strong hover:text-fg"
      >
        <GitLogo size={size} />
        <span>#{gh.number}</span>
      </a>
    );
  }
  return (
    <span title={label} aria-label={label} role="img" className="inline-flex shrink-0 items-center">
      <GitLogo size={size} />
    </span>
  );
}
