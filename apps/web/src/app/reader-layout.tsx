import type { UseQueryResult } from '@tanstack/react-query';
import type { Issue, IssueSummary } from '@papermorning/api-client';
import { ChevronDown, LogOut, Settings2, UserRound } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useOutletContext, useParams } from 'react-router-dom';
import { Wordmark } from '../components/editorial';
import { useGetIssue, useListIssues } from '@papermorning/api-client';
import { formatDate } from '../lib/dates';
import { readyEditions } from '../lib/edition';
import { isIssueId, issuePath, outlookPath, researchAnchor } from '../lib/routes';
import { useSession } from '../features/auth/session';
import { PdfButton } from '../features/issues/pdf-button';

function ReaderAccount() {
  const { user, logout, logoutPending } = useSession();
  const menu = useRef<HTMLDetailsElement>(null);
  const [error, setError] = useState(false);
  if (!user) return null;
  return (
    <details
      className="account-menu"
      ref={menu}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.currentTarget.open = false;
        event.currentTarget.querySelector('summary')?.focus();
      }}
    >
      <summary aria-label="Okur hesabı">
        <UserRound aria-hidden="true" />
        <span>{user.username}</span>
        <ChevronDown aria-hidden="true" />
      </summary>
      <div className="account-panel">
        <p className="account-email metadata">{user.email}</p>
        <Link
          to="/settings"
          onClick={() => {
            if (menu.current) menu.current.open = false;
          }}
        >
          <Settings2 aria-hidden="true" /> Tercihler
        </Link>
        <button
          type="button"
          disabled={logoutPending}
          onClick={async () => {
            setError(false);
            try {
              await logout();
            } catch {
              setError(true);
            }
          }}
        >
          <LogOut aria-hidden="true" />
          {logoutPending ? 'Çıkış yapılıyor…' : 'Çıkış yap'}
        </button>
        {error && (
          <p role="alert" className="inline-error">
            Çıkış yapılamadı. Yeniden deneyin.
          </p>
        )}
      </div>
    </details>
  );
}

export function ReaderLayout() {
  const { issueId: routeId } = useParams();
  const issueId = isIssueId(routeId) ? routeId : undefined;
  const location = useLocation();
  const onHome = location.pathname === '/';
  const compact = /\/(?:articles\/[^/]+|outlook)\/?$/.test(location.pathname);
  const issueList = useListIssues();
  const issues = readyEditions(issueList.data ?? []);
  const latest = issues[0];
  const openId = issueId ?? (onHome ? latest?.id : undefined);
  const issueQuery = useGetIssue(openId ?? '', { query: { enabled: Boolean(openId) } });
  const issue = issueQuery.data;
  const navId = issueId ?? latest?.id;
  const summary = issueId ? issues.find((entry) => entry.id === issueId) : latest;
  const date = issue?.issueDate ?? summary?.issueDate;
  const number =
    issue?.content.edition?.number ?? issue?.content.issueNumber ?? summary?.issueNumber;
  const research = navId ? `${issueId ? issuePath(navId) : '/'}#${researchAnchor}` : undefined;
  const outletContext = { issueList, issues, latest, issueQuery };
  return (
    <div className={`shell reader-shell${compact ? ' reader-shell-compact' : ''}`}>
      <a href="#icerik" className="button skip-link">
        İçeriğe geç
      </a>
      <header className="masthead">
        <div className="masthead-utility">
          <div className="issue-meta">
            {date && <time dateTime={date}>{formatDate(date)}</time>}
            {number !== undefined && <span>Sayı {number}</span>}
          </div>
          <div className="masthead-actions">
            {issue && (
              <PdfButton key={issue.id} issueId={issue.id} issueDate={issue.issueDate} compact />
            )}
            <ReaderAccount />
          </div>
        </div>
        <div className="masthead-title">
          <Wordmark />
          <p>Araştırma ve Bilim Dergisi</p>
        </div>
        <nav className="main-nav" aria-label="Ana menü">
          <NavLink to="/" end>
            Son Sayı
          </NavLink>
          {research ? (
            <Link
              to={research}
              aria-current={location.hash === `#${researchAnchor}` ? 'location' : undefined}
            >
              Araştırmalar
            </Link>
          ) : (
            <span>Araştırmalar</span>
          )}
          {navId ? (
            <NavLink to={outlookPath(navId)}>Ufuk Raporu</NavLink>
          ) : (
            <span>Ufuk Raporu</span>
          )}
          <NavLink to="/archive">Arşiv</NavLink>
          <NavLink to="/settings">Tercihler</NavLink>
        </nav>
      </header>
      <main className="reader-main" id="icerik" tabIndex={-1}>
        <Outlet context={outletContext} />
      </main>
      <footer className="reader-footer">
        <Link to="/">PaperMorning</Link>
        <span>Araştırma ve Bilim Dergisi</span>
        <Link to="/archive">Arşiv</Link>
      </footer>
    </div>
  );
}

export function useReaderData() {
  return useOutletContext<{
    issueList: UseQueryResult<IssueSummary[]>;
    issues: ReturnType<typeof readyEditions>;
    latest: ReturnType<typeof readyEditions>[number] | undefined;
    issueQuery: UseQueryResult<Issue>;
  }>();
}
