import { useState, type FormEvent } from 'react';
import { Database, KeyRound, Trash2, UserPlus } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api, type Role, type UserRow } from '../../Service/endPoints';
import { dateTime } from '../../Service/format';
import { usePolling } from '../../Hooks/usePolling';
import { useAlert } from '../../Contexts/Alert_Context';
import { useAuth } from '../../Contexts/Auth_Context';
import { useConfirm } from '../../Contexts/Confirm_Context';
import './Users_Page.scss';

const ROLES: Role[] = ['USER', 'ADMIN'];

const New_User_Form = ({ onCreated }: { onCreated: () => void }) => {
  const { t } = useTranslation();
  const alert = useAlert();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<Role>('USER');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.createUser({ username, password, role });
      setUsername('');
      setPassword('');
      setRole('USER');
      alert.ok(t('users.created'));
      onCreated();
    } catch (err) {
      alert.fail(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="card new-user" onSubmit={(e) => void submit(e)} autoComplete="off">
      <h3>{t('users.new')}</h3>
      <label className="field">
        <span>{t('users.username')}</span>
        <input className="input" value={username} onChange={(e) => setUsername(e.target.value)} required minLength={3} maxLength={40} />
      </label>
      <label className="field">
        <span>{t('users.password')}</span>
        <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8} autoComplete="new-password" />
      </label>
      <label className="field">
        <span>{t('users.role')}</span>
        <select className="input" value={role} onChange={(e) => setRole(e.target.value as Role)}>
          {ROLES.map((r) => (
            <option key={r} value={r}>
              {t(`users.roles.${r}`)}
            </option>
          ))}
        </select>
      </label>
      <button className="btn primary" disabled={busy || username.length < 3 || password.length < 8}>
        <UserPlus size={15} />
        {t('actions.create')}
      </button>
    </form>
  );
};

const Password_Field = ({ user, onDone }: { user: UserRow; onDone: () => void }) => {
  const { t } = useTranslation();
  const alert = useAlert();
  const [value, setValue] = useState('');

  const save = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await api.updateUser(user.id, { password: value });
      alert.ok(t('users.passwordChanged'));
      onDone();
    } catch (err) {
      alert.fail(err);
    }
  };

  return (
    <form className="password-field" onSubmit={(e) => void save(e)} autoComplete="off">
      <input
        className="input"
        type="password"
        placeholder={t('users.newPassword')}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        minLength={8}
        autoComplete="new-password"
        autoFocus
      />
      <button className="btn primary" disabled={value.length < 8}>
        {t('actions.save')}
      </button>
      <button type="button" className="btn ghost" onClick={onDone}>
        {t('actions.cancel')}
      </button>
    </form>
  );
};

const Users_Page = () => {
  const { t } = useTranslation();
  const alert = useAlert();
  const confirm = useConfirm();
  const { user: me } = useAuth();
  const { data, refresh } = usePolling(api.users, null);
  const [editing, setEditing] = useState<string | null>(null);

  const changeRole = async (u: UserRow, role: Role) => {
    try {
      await api.updateUser(u.id, { role });
    } catch (e) {
      alert.fail(e);
    }
    void refresh();
  };

  const remove = async (u: UserRow) => {
    if (!(await confirm(t('users.confirmDelete', { name: u.username })))) return;
    try {
      await api.deleteUser(u.id);
    } catch (e) {
      alert.fail(e);
    }
    void refresh();
  };

  return (
    <div className="page users-page">
      <div className="page-head">
        <div>
          <h1>{t('users.title')}</h1>
          <p>{t('users.subtitle')}</p>
        </div>
      </div>
      <New_User_Form onCreated={() => void refresh()} />
      <div className="card table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>{t('users.username')}</th>
              <th>{t('users.role')}</th>
              <th>{t('users.devices')}</th>
              <th>{t('users.entries')}</th>
              <th>{t('users.createdAt')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data?.map((u) => (
              <tr key={u.id}>
                <td>
                  <strong>{u.username}</strong>
                  {u.id === me?.id && <span className="muted"> ({t('users.you')})</span>}
                </td>
                <td>
                  <select className="input role" value={u.role} onChange={(e) => void changeRole(u, e.target.value as Role)} disabled={u.id === me?.id}>
                    {ROLES.map((r) => (
                      <option key={r} value={r}>
                        {t(`users.roles.${r}`)}
                      </option>
                    ))}
                  </select>
                </td>
                <td>{u._count.devices}</td>
                <td>{u._count.entries}</td>
                <td className="muted">{dateTime(u.createdAt)}</td>
                <td>
                  {editing === u.id ? (
                    <Password_Field user={u} onDone={() => setEditing(null)} />
                  ) : (
                    <div className="row-actions">
                      <Link className="btn ghost" to={`/users/${u.id}`} title={t('actions.open')} aria-label={t('actions.open')}>
                        <Database size={15} />
                      </Link>
                      <button className="btn ghost" onClick={() => setEditing(u.id)} title={t('users.changePassword')} aria-label={t('users.changePassword')}>
                        <KeyRound size={15} />
                      </button>
                      <button
                        className="btn ghost danger"
                        onClick={() => void remove(u)}
                        disabled={u.id === me?.id}
                        title={t('actions.delete')}
                        aria-label={t('actions.delete')}
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {data && !data.length && <p className="muted">{t('users.none')}</p>}
      </div>
    </div>
  );
};

export default Users_Page;
