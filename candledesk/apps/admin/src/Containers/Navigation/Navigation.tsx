import { Activity, Download, KeyRound, LogOut, Monitor, Moon, PackageCheck, Sun, Users } from 'lucide-react';
import { NavLink } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../Contexts/Auth_Context';
import { useTheme } from '../../Contexts/Theme_Context';
import { LANGUAGES, currentLanguage, setLanguage, type LanguageCode } from '../../i18n';
import './Navigation.scss';

/** A página de download da app (GitHub Pages do projeto). */
const DOWNLOAD_URL = 'https://ttiagosousa.github.io/OpenChartsCandle/candledesk/';

const LINKS = [
  { to: '/status', icon: Activity, label: 'nav.status' },
  { to: '/providers', icon: KeyRound, label: 'nav.providers' },
  { to: '/users', icon: Users, label: 'nav.users' },
  { to: '/devices', icon: Monitor, label: 'nav.devices' },
  { to: '/versions', icon: PackageCheck, label: 'nav.versions' },
] as const;

const Navigation = () => {
  const { t } = useTranslation();
  const { user, logout } = useAuth();
  const { theme, toggle } = useTheme();

  return (
    <nav className="navigation">
      <div className="brand">
        <img src="/icon.svg" alt="" width={26} height={26} />
        <span>{t('app.name')}</span>
        <small>{t('app.admin')}</small>
      </div>
      <div className="links">
        {LINKS.map(({ to, icon: Icon, label }) => (
          <NavLink key={to} to={to} className={({ isActive }) => `link ${isActive ? 'active' : ''}`}>
            <Icon size={17} />
            <span>{t(label)}</span>
          </NavLink>
        ))}
        <a className="link" href={DOWNLOAD_URL} target="_blank" rel="noopener noreferrer">
          <Download size={17} />
          <span>{t('nav.download')}</span>
        </a>
      </div>
      <div className="foot">
        <div className="prefs">
          <button className="btn ghost" onClick={toggle} title={t('nav.theme')} aria-label={t('nav.theme')}>
            {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
          </button>
          <select
            className="input lang"
            aria-label={t('nav.language')}
            value={currentLanguage()}
            onChange={(e) => void setLanguage(e.target.value as LanguageCode)}
          >
            {LANGUAGES.map((l) => (
              <option key={l.code} value={l.code}>
                {l.name}
              </option>
            ))}
          </select>
        </div>
        <div className="me">
          <span className="muted">{user?.username}</span>
          <button className="btn ghost" onClick={() => void logout()} title={t('nav.logout')} aria-label={t('nav.logout')}>
            <LogOut size={16} />
          </button>
        </div>
      </div>
    </nav>
  );
};

export default Navigation;
