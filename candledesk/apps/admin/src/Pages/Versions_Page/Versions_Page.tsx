import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, ExternalLink, RefreshCw } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api, type UpdateStatus } from '../../Service/endPoints';
import { dateTime } from '../../Service/format';
import { usePolling } from '../../Hooks/usePolling';
import { useAlert } from '../../Contexts/Alert_Context';
import { useConfirm } from '../../Contexts/Confirm_Context';
import './Versions_Page.scss';

/** As notas das releases em markdown simples: títulos, listas e parágrafos (sem HTML). */
function Notes({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  let list: string[] = [];
  const flush = () => {
    if (list.length) blocks.push(<ul key={blocks.length}>{list.map((item, i) => <li key={i}>{item}</li>)}</ul>);
    list = [];
  };
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    // Continuação de um item da lista (linha indentada).
    if (list.length && line && /^\s/.test(raw)) {
      list[list.length - 1] += ` ${line.replace(/\*\*/g, '')}`;
      continue;
    }
    const item = /^[-*]\s+(.*)$/.exec(line);
    if (item) {
      list.push(item[1].replace(/\*\*/g, ''));
      continue;
    }
    flush();
    if (!line) continue;
    const head = /^#{1,6}\s+(.*)$/.exec(line);
    blocks.push(head ? <h4 key={blocks.length}>{head[1]}</h4> : <p key={blocks.length}>{line.replace(/\*\*/g, '')}</p>);
  }
  flush();
  return <div className="notes">{blocks}</div>;
}

const ACTIVE = new Set(['queued', 'running']);

/**
 * As versões do servidor, com as notas. Qualquer versão mais recente do que a instalada
 * pode ser instalada daqui (saltar versões não faz mal); voltar atrás não, porque as
 * migrações da base de dados não se desfazem.
 */
const Versions_Page = () => {
  const { t } = useTranslation();
  const alert = useAlert();
  const confirm = useConfirm();
  const list = usePolling(() => api.releases(false), null);
  const [refreshing, setRefreshing] = useState(false);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [watching, setWatching] = useState(false);
  const logRef = useRef<HTMLPreElement>(null);

  // Ao abrir: há uma atualização a correr (pedida noutro separador)? Segue-a.
  useEffect(() => {
    void api
      .updateStatus()
      .then((s) => {
        setStatus(s);
        if (ACTIVE.has(s.state)) setWatching(true);
      })
      .catch(() => undefined);
  }, []);

  // Durante a atualização o servidor reinicia: os pedidos falham uns segundos e continua-se.
  useEffect(() => {
    if (!watching) return;
    const id = setInterval(() => {
      void api
        .updateStatus()
        .then((s) => {
          setStatus(s);
          if (!ACTIVE.has(s.state)) {
            setWatching(false);
            void list.refresh();
          }
        })
        .catch(() => undefined);
    }, 2000);
    return () => clearInterval(id);
  }, [watching, list]);

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [status?.log.length]);

  const refresh = async () => {
    setRefreshing(true);
    try {
      list.setData(await api.releases(true));
    } catch (e) {
      alert.fail(e);
    } finally {
      setRefreshing(false);
    }
  };

  const install = async (tag: string, version: string) => {
    if (!(await confirm(t('versions.confirm', { version, installed: list.data?.installed }), false))) return;
    try {
      setStatus(await api.update(tag));
      setWatching(true);
    } catch (e) {
      alert.fail(e);
    }
  };

  const toggle = (tag: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (next.has(tag)) next.delete(tag);
      else next.add(tag);
      return next;
    });

  const data = list.data;
  const busy = !!status && ACTIVE.has(status.state);
  const showStatus = status && status.state !== 'idle' && (busy || status.finishedAt);

  return (
    <div className="page versions-page">
      <div className="page-head">
        <div>
          <h1>{t('versions.title')}</h1>
          <p>{t('versions.subtitle')}</p>
        </div>
        <button className="btn" onClick={() => void refresh()} disabled={refreshing}>
          <RefreshCw size={15} className={refreshing ? 'spin' : ''} />
          {t('versions.refresh')}
        </button>
      </div>

      {data && (
        <div className="card summary">
          <span>
            {t('versions.installed')}: <strong>{data.installed}</strong>
          </span>
          {data.offline && <span className="tag warn">{t('versions.offline')}</span>}
          {!data.updatesEnabled && <span className="tag warn">{t('versions.serverOnly')}</span>}
        </div>
      )}

      {showStatus && (
        <div className={`card update-status ${status.state}`}>
          <div className="update-head">
            <strong>
              {status.state === 'success'
                ? t('versions.state.success', { target: status.target })
                : status.state === 'failed'
                  ? t('versions.state.failed', { target: status.target })
                  : status.state === 'queued'
                    ? t('versions.state.queued', { target: status.target })
                    : t(`versions.steps.${status.step ?? 'fetch'}`, { defaultValue: status.message ?? status.step ?? '' })}
            </strong>
            {busy && <RefreshCw size={15} className="spin" />}
            {status.finishedAt && <span className="muted">{dateTime(status.finishedAt)}</span>}
          </div>
          {status.state === 'failed' && status.message && <p className="muted">{status.message}</p>}
          {status.state === 'success' && (
            <button className="btn primary" onClick={() => window.location.reload()}>
              {t('versions.reload')}
            </button>
          )}
          {status.log.length > 0 && (
            <pre className="update-log" ref={logRef}>
              {status.log.join('\n')}
            </pre>
          )}
        </div>
      )}

      {data && !data.releases.length && <p className="muted">{t('versions.empty')}</p>}

      <div className="releases">
        {data?.releases.map((r) => {
          const expanded = open.has(r.tag);
          return (
            <article key={r.tag} className={`card release ${r.installed ? 'installed' : ''} ${expanded ? 'expanded' : ''}`}>
              <div className="release-head" role="button" tabIndex={0} aria-expanded={expanded} onClick={() => toggle(r.tag)} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), toggle(r.tag))}>
                <ChevronDown size={16} className="chevron" />
                <strong className="version">{r.version}</strong>
                {r.installed && <span className="tag ok">{t('versions.badgeInstalled')}</span>}
                {r.newer && <span className="tag new">{t('versions.badgeNew')}</span>}
                <span className="muted date">{r.date ? dateTime(r.date) : ''}</span>
                {r.newer && data.updatesEnabled && (
                  <button
                    className="btn primary"
                    disabled={busy}
                    onClick={(e) => {
                      e.stopPropagation();
                      void install(r.tag, r.version);
                    }}
                  >
                    {t('versions.install')}
                  </button>
                )}
              </div>
              {expanded && (
                <div className="release-body">
                  {r.notes ? <Notes text={r.notes} /> : <p className="muted">{t('versions.noNotes')}</p>}
                  <a className="muted link-out" href={r.url} target="_blank" rel="noopener noreferrer">
                    {t('versions.onGithub')} <ExternalLink size={13} />
                  </a>
                </div>
              )}
            </article>
          );
        })}
      </div>
    </div>
  );
};

export default Versions_Page;
