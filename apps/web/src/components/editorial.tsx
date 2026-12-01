import { ArrowLeft, ArrowRight, ArrowUpRight, BookOpen, RotateCw } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { safeSourceUrl } from '../lib/routes';

export function Wordmark({ linked = true }: { linked?: boolean }) {
  const name = (
    <>
      Paper<span>Morning</span>
    </>
  );
  return linked ? (
    <Link className="wordmark" to="/" aria-label="PaperMorning ana sayfa">
      {name}
    </Link>
  ) : (
    <div className="wordmark">{name}</div>
  );
}

export function SectionTitle({ children, id }: { children: ReactNode; id?: string }) {
  return (
    <h2 className="section-title" id={id}>
      {children}
    </h2>
  );
}

export function TextLink({
  to,
  children,
  back = false,
}: {
  to: string;
  children: ReactNode;
  back?: boolean;
}) {
  return (
    <Link to={to} className="text-link">
      {back && <ArrowLeft aria-hidden="true" />}
      {children}
      {!back && <ArrowRight aria-hidden="true" />}
    </Link>
  );
}

export function SourceLink({ url, children }: { url?: string | null; children: ReactNode }) {
  const href = safeSourceUrl(url);
  return href ? (
    <a href={href} className="source-link" target="_blank" rel="noreferrer">
      {children}
      <ArrowUpRight aria-hidden="true" />
    </a>
  ) : (
    <span>{children}</span>
  );
}

export function Paragraphs({ text }: { text: string }) {
  return text
    .trim()
    .split(/\n\s*\n/)
    .filter(Boolean)
    .map((paragraph, index) => <p key={index}>{paragraph}</p>);
}

export function List({ items }: { items: readonly string[] }) {
  return items.length ? (
    <ul>
      {items.map((item, index) => (
        <li key={index}>{item}</li>
      ))}
    </ul>
  ) : null;
}

export function Notice({
  title,
  children,
  action,
  pending = false,
  error = false,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  pending?: boolean;
  error?: boolean;
}) {
  return (
    <section
      className="notice"
      role={error ? 'alert' : pending ? 'status' : undefined}
      aria-busy={pending || undefined}
    >
      <BookOpen className="notice-icon" aria-hidden="true" />
      <h1>{title}</h1>
      {children && <p>{children}</p>}
      {action}
    </section>
  );
}

export function Retry({ onClick }: { onClick: () => void }) {
  return (
    <button className="button secondary" onClick={onClick} type="button">
      <RotateCw aria-hidden="true" /> Yeniden dene
    </button>
  );
}

export function Missing({ title = 'Bu sayfa bulunamadı' }: { title?: string }) {
  return (
    <Notice
      title={title}
      action={
        <TextLink to="/" back>
          Son sayıya dön
        </TextLink>
      }
    >
      Bu bağlantıyı kontrol edin veya son sayıya dönün.
    </Notice>
  );
}
